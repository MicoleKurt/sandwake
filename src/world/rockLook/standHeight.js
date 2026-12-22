/**
 * v2-props G0: the height the player stands at on rock pavement is the height of the drawn
 * pavement mesh, not an analytic surface near it.
 *
 * The LOD 0 pavement is a global lattice (0.6 m vertices; 48 m tiles of 80 cells line up),
 * so a vertex is addressed by its integer lattice index. `buildPavementTile` computes every
 * LOD 0 vertex through the same vertex function (`paveVertex` in scatter.js, registered
 * here with `setPaveVertex`), and `paveMeshY` interpolates the same triangles the tile
 * emits (same "flatter diagonal" split, same emit rule). Mesh and query cannot drift apart.
 *
 * Pure: no three.js, no allocation per query (direct-mapped vertex cache in typed arrays).
 */

/** LOD 0 vertex spacing, metres (PAVE_CELL[0] in scatter.js). */
export const STAND_CELL = 0.6;

/** v2-props B1.5: no pavement cell where the bare heightfield slope is above this. */
export const STAND_MAX_SLOPE = 0.7;

/** A cell is paved when any of its corners has exposure (rock - sandTop) above this. */
export const STAND_EXPOSED = -0.3;

// 16384 vertices (about 76 x 76 m of lattice): a frame's coherent queries near the camera
// (player, camera, footprints, rider) stay resident from frame to frame.
const CACHE = 16384;
const MASK = CACHE - 1;
const EMPTY = 0x7fffffff;
const keyX = new Int32Array(CACHE).fill(EMPTY);
const keyZ = new Int32Array(CACHE).fill(EMPTY);
const valY = new Float64Array(CACHE); // f64: a hit returns exactly what a miss returns (order-independent)
const valE = new Float64Array(CACHE);

/** @type {((ix: number, iz: number, exclude: ((x: number, z: number) => boolean)|null, out: {y: number, e: number}) => void)|null} */
let vertexFn = null;
/** @type {((x: number, z: number) => boolean)|null} */
let excludeFn = null;
const OUT = { y: 0, e: 0 };

/**
 * Register the LOD 0 pavement vertex function (scatter.js does this at load).
 * @param {(ix: number, iz: number, exclude: ((x: number, z: number) => boolean)|null, out: {y: number, e: number}) => void} fn
 */
export function setPaveVertex(fn) {
  vertexFn = fn;
  clearStandCache();
}

/**
 * The landmark exclusion the pavement tiles are built with (scatter's `underLandmark`).
 * Clears the cache: exclusion changes when a formation finishes.
 * @param {((x: number, z: number) => boolean)|null} fn
 */
export function setStandExclude(fn) {
  excludeFn = fn;
  clearStandCache();
}

/** The exclusion currently in force (tiles are built with the same one). */
export function standExclude() {
  return excludeFn;
}

// Bare heightfield at lattice points, cached: a vertex's slope reads its four lattice
// neighbours, so a cold cell needs 12 field samples instead of 20.
const HCACHE = 32768;
const HMASK = HCACHE - 1;
const hKeyX = new Int32Array(HCACHE).fill(EMPTY);
const hKeyZ = new Int32Array(HCACHE).fill(EMPTY);
const hVal = new Float64Array(HCACHE);
/** @type {((x: number, z: number) => number)|null} */
let fieldFn = null;

/**
 * Register the bare heightfield used for lattice heights (scatter.js does this at load).
 * @param {(x: number, z: number) => number} fn
 */
export function setLatticeField(fn) {
  fieldFn = fn;
  hKeyX.fill(EMPTY);
  hKeyZ.fill(EMPTY);
}

/**
 * Bare heightfield at lattice point (ix * STAND_CELL, iz * STAND_CELL), cached (f64: the
 * same value every time, so tile build and query agree exactly).
 * @param {number} ix
 * @param {number} iz
 * @returns {number}
 */
export function latticeH(ix, iz) {
  const k = (Math.imul(ix, 83492791) ^ Math.imul(iz, 19349669)) & HMASK;
  if (hKeyX[k] === ix && hKeyZ[k] === iz) return hVal[k];
  const h = fieldFn(ix * STAND_CELL, iz * STAND_CELL);
  hKeyX[k] = ix;
  hKeyZ[k] = iz;
  hVal[k] = h;
  return h;
}

/** Forget every cached vertex (tests; exclusion changes). */
export function clearStandCache() {
  keyX.fill(EMPTY);
  keyZ.fill(EMPTY);
}

let cy = 0;
let ce = 0;
/** Look up (or compute and cache) lattice vertex (ix, iz) into cy / ce. */
function vtx(ix, iz) {
  const k = (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & MASK;
  if (keyX[k] === ix && keyZ[k] === iz) {
    cy = valY[k];
    ce = valE[k];
    return;
  }
  vertexFn(ix, iz, excludeFn, OUT);
  keyX[k] = ix;
  keyZ[k] = iz;
  valY[k] = cy = OUT.y;
  valE[k] = ce = OUT.e;
}

/**
 * Height of the drawn LOD 0 pavement mesh at (x, z), or -Infinity where no pavement
 * triangle is emitted.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function paveMeshY(x, z) {
  if (!vertexFn) return -Infinity;
  const fx = x / STAND_CELL;
  const fz = z / STAND_CELL;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  vtx(i, j);
  const ya = cy;
  const ea = ce;
  vtx(i + 1, j);
  const yb = cy;
  const eb = ce;
  vtx(i, j + 1);
  const yc = cy;
  const ec = ce;
  vtx(i + 1, j + 1);
  const yd = cy;
  const ed = ce;
  if (ea <= STAND_EXPOSED && eb <= STAND_EXPOSED && ec <= STAND_EXPOSED && ed <= STAND_EXPOSED) return -Infinity;
  {
    // Same slope rule as buildPavementTile (bare lattice heights at the four corners).
    const ha = latticeH(i, j);
    const hb = latticeH(i + 1, j);
    const hc = latticeH(i, j + 1);
    const hd = latticeH(i + 1, j + 1);
    if (Math.hypot((hb - ha + hd - hc) * 0.5, (hc - ha + hd - hb) * 0.5) / STAND_CELL > STAND_MAX_SLOPE) return -Infinity;
  }
  // a = (i, j), b = (i+1, j), c = (i, j+1), d = (i+1, j+1); same split as buildPavementTile.
  if (Math.abs(ya - yd) <= Math.abs(yb - yc)) {
    // Triangles (a, c, d) and (a, d, b).
    return v >= u ? ya + (yd - yc) * u + (yc - ya) * v : ya + (yb - ya) * u + (yd - yb) * v;
  }
  // Triangles (a, c, b) and (b, c, d).
  return u + v <= 1 ? ya + (yb - ya) * u + (yc - ya) * v : yd + (yc - yd) * (1 - u) + (yb - yd) * (1 - v);
}
