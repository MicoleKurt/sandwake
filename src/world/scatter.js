/**
 * Rock in the world (WP2 section 3, 4.6, 4.7): formations, small rocks, rock pavement,
 * arches, colliders and the authored First Camp dressing.
 *
 * Layers, all deterministic from the world seed and the heightfield:
 *  - Landmarks (whole chart, planned at init, time-sliced): eroded sandstone buttes, fins,
 *    spires and towers 80..300 m tall as unique meshes with three LODs. Every butte that the
 *    heightfield raises in Kessamir Reach is wrapped by a mesh that encloses it, so its
 *    terrain cliffs are never seen. Rings follow the strata beds, so hard beds stand out as
 *    ledges and overhangs exactly where the colour bands are; vertical fluting, clefts,
 *    alcoves, a caprock with an overhang and a talus skirt that drapes over the terrain.
 *    Fallen blocks are scattered on every skirt. Natural arches.
 *  - Rock pavement (ring of 48 m tiles around the camera): wherever the ground is rock,
 *    a Voronoi mosaic of cracked, bevelled sandstone plates with gaps, bedding steps and
 *    heaved plates. On steep rock the plate tops stay level, which turns slopes into
 *    stepped ledges.
 *  - Small rocks (ring of 256 m chunks): boulders, slabs, scree and rubble per region
 *    rules, instanced per archetype and LOD.
 *  - Colliders: circles and polar outlines in a 32 m grid hash; the player is pushed out
 *    on foot. `obstaclesNear(x, z, r, out)` for the Waker.
 *  - First Camp dressing: shade cloth on poles, fire ring with ash, jars, a blanket roll.
 * @module world/scatter
 */
import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createNoise } from '../core/noise.js';
import { mulberry32, hash2 } from '../core/rng.js';
import { BEACON_SITES, FIRST_CAMP, CHART_HALF, REGION_INDEX, sampleTerrain, heightAt as hfHeightAt } from './heightfield.js';
import { regionWeights } from './regions.js';
import { createRockMaterial, getRockResources, useRockShadows, setRockTier, hardnessAt, paletteForRegion, strataY, jointAt, PALETTE } from './rockMaterial.js';
import { buildStone } from './rockLook/stoneShape.js';
import { FORM_LOD, setFormationTier, formationFieldLook, formationTopExtra, cleanFormationNet, formationVertexLook, splitCreasesSliced } from './rockLook/formationShape.js';
import { paveTuckNoise, setPaveRing } from './rockLook/pavementLook.js';
import { setPaveVertex, paveMeshY, setStandExclude, standExclude, clearStandCache, setLatticeField, latticeH, STAND_MAX_SLOPE } from './rockLook/standHeight.js';
import { buildCampLook } from './props/camp.js';
import { createFormationContact } from './props/contactShadows.js';
import { placeTalusExtra } from './rockLook/talus.js';
import { buildBrinePoolsLook } from './props/brinePool.js';

// ---------------------------------------------------------------------------------------
// Conventions (WP2 spec 0.1)

const CONV = {
  /** Small-rock streaming chunk, metres. */
  CHUNK: 256,
  /** Pavement tile, metres. */
  TILE: 48,
  /** Pavement plate cell near the camera, metres. */
  CELL: 4,
  /** Collider grid hash cell, metres. */
  GRID: 32,
  /** No small rocks this close to First Camp, metres. */
  CAMP_CLEAR: 30,
  /** No small rocks this close to a beacon site, metres. */
  BEACON_CLEAR: 22,
  /** Player collision radius, metres. */
  PLAYER_R: 0.35,
  SEED: 0x0c4a7e11,
};

/** Per-preset budgets (WP2 spec 12, plus pavement and formation LOD ranges). */
const BUDGET = {
  low: { ring: 1, density: 0.35, cap: 1200, pave: 1, paveFar: 1, lod0: 350, lod1: 1400, sliceMs: 1.5 },
  medium: { ring: 2, density: 0.6, cap: 2500, pave: 2, paveFar: 2, lod0: 500, lod1: 1700, sliceMs: 2 },
  high: { ring: 2, density: 0.85, cap: 4500, pave: 2, paveFar: 2, lod0: 650, lod1: 2600, sliceMs: 2.5 },
  ultra: { ring: 3, density: 1.0, cap: 7000, pave: 3, paveFar: 2, lod0: 900, lod1: 3500, sliceMs: 3 },
};

/** Small-rock record layout (generateChunk, talus): GROUND is the support height under the rock. */
export const REC = Object.freeze({ TYPE: 0, VARIANT: 1, X: 2, Y: 3, Z: 4, YAW: 5, TILT_X: 6, TILT_Z: 7, SCALE: 8, PRIORITY: 9, PALETTE: 10, GROUND: 11, STRIDE: 12 });

/** Small-rock types. */
export const ROCK_TYPE = Object.freeze({ BOULDER: 0, SLAB: 1, SCREE: 2, BLOCK: 3, CRYSTAL: 4 });
const TYPE_NAMES = ['boulder', 'slab', 'scree', 'block', 'crystal'];
const VARIANTS = [4, 3, 3, 3, 3];
/** Shape level (rockLook/stoneShape.js: 0 roughened, 1 bevelled, 2 bare hull) per type and LOD. */
const LOD_DETAIL = [
  [0, 1, 2],
  [0, 2],
  [1, 2],
  [0, 1, 2],
  [0],
];

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------------------
// Small pure helpers

/**
 * Integer hash of a seed, two integers and a layer id (WP2 spec 0.1).
 * @param {number} seed
 * @param {number} a
 * @param {number} b
 * @param {number} layer
 * @returns {number} unsigned 32-bit
 */
export function hash32(seed, a, b, layer) {
  let h = (seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(layer | 0, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0, e1, v) {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** @param {number} v */
function fract01(v) {
  return v - Math.floor(v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** 3D value noise in [-1, 1] (lattice hash, quintic fade). */
function vnoise3(x, y, z, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fy = y - yi;
  const fz = z - zi;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const v = (i, j, k) => (hash32(seed, xi + i + (zi + k) * 7919, yi + j, 3) / 4294967296) * 2 - 1;
  const x00 = lerp(v(0, 0, 0), v(1, 0, 0), ux);
  const x10 = lerp(v(0, 1, 0), v(1, 1, 0), ux);
  const x01 = lerp(v(0, 0, 1), v(1, 0, 1), ux);
  const x11 = lerp(v(0, 1, 1), v(1, 1, 1), ux);
  return lerp(lerp(x00, x10, uy), lerp(x01, x11, uy), uz);
}

function fbm3(x, y, z, seed, oct) {
  let s = 0;
  let a = 0.5;
  let n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * vnoise3(x, y, z, seed + i * 101);
    n += a;
    x *= 2.03;
    y *= 2.03;
    z *= 2.03;
    a *= 0.5;
  }
  return s / n;
}

const N2 = createNoise(CONV.SEED ^ 0x77);

function nearExclusion(x, z, campR, beaconR) {
  const dc = Math.hypot(x - FIRST_CAMP.x, z - FIRST_CAMP.z);
  if (dc < campR) return true;
  for (const b of BEACON_SITES) if (Math.hypot(x - b.x, z - b.z) < beaconR) return true;
  return false;
}

// ---------------------------------------------------------------------------------------
// Archetype geometry: chiselled boulders, slabs, scree and angular blocks

/**
 * @typedef {Object} RockArchetype
 * @property {THREE.BufferGeometry} geometry unit-sized (largest horizontal extent 1)
 * @property {number} height   height in unit scale
 * @property {number} halfWidth mean horizontal half extent in unit scale
 */

/** Stone kinds of rockLook/stoneShape.js by ROCK_TYPE. */
const STONE_KIND = ['boulder', 'slab', 'scree', 'block'];

/**
 * A loose rock (v2-rocks R4): a cut and bevelled polyhedron, the same planes at every level.
 * @param {number} type ROCK_TYPE
 * @param {number} variant
 * @param {number} level 0 near (roughened) .. 2 far (bare hull)
 * @returns {RockArchetype}
 */
export function buildRockArchetype(type, variant, level) {
  const rand = mulberry32(hash32(CONV.SEED, type, variant, 7));
  if (type === ROCK_TYPE.CRYSTAL) return buildCrystalCluster(rand);
  const seed = (hash32(CONV.SEED, type, variant, 8) & 0xffff) >>> 0;
  const st = buildStone({ kind: /** @type {any} */ (STONE_KIND[type]), rand, level, noise: (x, y, z) => fbm3(x, y, z, seed, 2) });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(st.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(st.normal, 3));
  geo.setIndex(new THREE.BufferAttribute(st.index, 1));
  const n = st.wear.length;
  const ao = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    ao[i * 4] = Math.max(0, -st.normal[i * 3 + 1]) * 0.25;
    ao[i * 4 + 1] = st.wear[i] * 0.8;
    ao[i * 4 + 3] = type === ROCK_TYPE.SLAB ? 0.9 : 1;
  }
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
  geo.computeBoundingSphere();
  return { geometry: geo, height: st.height, halfWidth: st.halfWidth };
}

/**
 * Salt crystal cluster (Saltglass Pan, spec 4.6): 5..9 small square prisms, 5..20 cm,
 * leaning out of a common root; unit width like the other archetypes.
 * @param {() => number} rand
 * @returns {RockArchetype}
 */
function buildCrystalCluster(rand) {
  const parts = [];
  const n = 5 + Math.floor(rand() * 5);
  for (let i = 0; i < n; i++) {
    const len = 0.25 + 0.75 * rand();
    const w = 0.12 + 0.12 * rand();
    const g = new THREE.BoxGeometry(w, len, w).translate(0, len / 2 - 0.05, 0);
    g.rotateY(rand() * TAU);
    g.rotateX((rand() - 0.5) * 1.1);
    g.rotateZ((rand() - 0.5) * 1.1);
    g.translate((rand() - 0.5) * 0.35, 0, (rand() - 0.5) * 0.35);
    g.deleteAttribute('uv');
    parts.push(g.toNonIndexed());
    g.dispose();
  }
  let geo = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const k = 1 / Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
  geo.translate(0, -Math.max(bb.min.y, -0.05), 0);
  geo.scale(k, k, k);
  geo = mergeVertices(geo, 1e-5);
  geo.computeVertexNormals();
  const cnt = geo.attributes.position.count;
  const ao = new Float32Array(cnt * 4);
  for (let i = 0; i < cnt; i++) ao.set([0, 0.4, 0, 0], i * 4);
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return { geometry: geo, height: geo.boundingBox.max.y, halfWidth: 0.35 };
}

/**
 * Per-vertex occlusion and curvature from the mesh itself (indexed geometry): concave
 * vertices darken, convex edges get edge wear, down-facing parts get a little occlusion.
 * Writes the `aRockAO` attribute.
 * @param {THREE.BufferGeometry} geo indexed, with normals
 * @param {number} sandiness
 */
export function bakeCurvatureAO(geo, sandiness) {
  const pos = geo.attributes.position.array;
  const nor = geo.attributes.normal.array;
  const idx = geo.index.array;
  const n = pos.length / 3;
  const acc = new Float32Array(n);
  const cnt = new Float32Array(n);
  const edge = (a, b) => {
    const dx = pos[b * 3] - pos[a * 3];
    const dy = pos[b * 3 + 1] - pos[a * 3 + 1];
    const dz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const l = Math.hypot(dx, dy, dz) || 1;
    acc[a] += (nor[a * 3] * dx + nor[a * 3 + 1] * dy + nor[a * 3 + 2] * dz) / l;
    cnt[a]++;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t];
    const b = idx[t + 1];
    const c = idx[t + 2];
    edge(a, b);
    edge(b, a);
    edge(b, c);
    edge(c, b);
    edge(c, a);
    edge(a, c);
  }
  const ao = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const k = -acc[i] / Math.max(1, cnt[i]);
    const down = Math.max(0, -nor[i * 3 + 1]);
    ao[i * 4] = clamp01(-k * 2.2) * 0.8 + down * 0.25;
    ao[i * 4 + 1] = Math.max(-1, Math.min(1, k * 3));
    ao[i * 4 + 2] = 0;
    ao[i * 4 + 3] = sandiness;
  }
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
}

// ---------------------------------------------------------------------------------------
// Rock pavement (pure): one welded surface that follows the heightfield

/**
 * Pavement shape constants, metres. The surface sits LIFT above the heightfield (so the
 * foundation's terrain mesh never pokes through), plates dome up to DOME between the
 * joints and fall back to LIFT in them; sloping rock is cut into bedding terraces BED
 * high whose risers carry RISE of the rise; along the rock/sand border the surface tucks
 * TUCK under the sand.
 */
// v2-props G0 3.3: STEP 0.36 -> 0.22 (exact collision makes a plate step a ramp over one cell);
// flattened further to CAMP_STEP inside 14 m of First Camp so the shelter stands on a floor.
export const PAVE = Object.freeze({ LIFT: 0.06, DOME: 0.13, SHOULDER: 0.32, BED: 0.42, RISE: 0.68, TUCK: 0.45, STEP: 0.22, CAMP_STEP: 0.08 });

/** Pavement tile size, vertex spacing and quality per LOD (0 near .. 2 far). */
const PAVE_TILE = [48, 48, 96];
const PAVE_CELL = [0.6, 1.5, 4];

const JOINT = { d: 0, master: 0, plate: 0, open: 0 };

/**
 * Height of the pavement above the heightfield at (x, z), metres. Pure. `cell` is the
 * vertex spacing the surface is built with: joint shoulders and terraces narrower than the
 * mesh can show are replaced by their mean, so every LOD has the same average height.
 * @param {number} x
 * @param {number} z
 * @param {number} h      heightfield height at (x, z)
 * @param {number} slope  heightfield slope magnitude (rise over run)
 * @param {number} cell   vertex spacing, metres
 * @returns {number}
 */
export function paveOffset(x, z, h, slope, cell) {
  jointAt(x, z, JOINT);
  const dome = PAVE.DOME * (0.7 + 0.3 * Math.sin(x * 0.31 + z * 0.17) * Math.sin(z * 0.23 - x * 0.11));
  // (v2-props S1 F3: the shoulder of a joint narrows and widens along it, 40-130%, so a
  // master joint is not a hollow of constant width.)
  const wAlong = 0.85 + 0.45 * Math.sin(x * 0.83 + z * 1.21 + 1.7 * Math.sin(x * 0.29 - z * 0.37));
  const t = clamp01(JOINT.d / (PAVE.SHOULDER * (0.5 + 0.5 * JOINT.open + 0.6 * JOINT.master) * wAlong));
  const sh = 1 - (1 - t * t * (3 - 2 * t)) * (0.35 + 0.65 * JOINT.open);
  const sharp = smoothstep(1.6, 0.8, cell);
  let off = PAVE.LIFT + dome * lerp(0.7, sh, sharp);
  // Bedding terraces on sloping rock, cut along the strata contours (treads nearly level,
  // short risers), so steps follow the beds and the colour bands.
  // In patches; bed thickness varies (monotone warp of the bed coordinate).
  const patch = smoothstep(-0.25, 0.35, Math.sin(x * 0.071 + 1.3) * Math.sin(z * 0.059 - 0.4) + 0.4 * Math.sin(x * 0.023 - z * 0.031));
  const tw = smoothstep(0.08, 0.3, slope) * (1 - smoothstep(1.0, 1.8, slope)) * patch;
  // Plates stand at their own heights (0 .. STEP) where there are no bedding terraces, so
  // joints read as steps, not lines drawn on a smooth sheet. Coarse LODs use the mean (same
  // average height at every LOD).
  const ph = fract01(Math.sin(JOINT.plate * 12.9898 + 0.31) * 43758.5453);
  const step = lerp(PAVE.CAMP_STEP, PAVE.STEP, smoothstep(14, 22, Math.hypot(x - FIRST_CAMP.x, z - FIRST_CAMP.z)));
  off += step * lerp(0.5, ph, sharp) * (1 - tw) * (1 - smoothstep(0.35, 0.7, slope));
  if (tw > 0) {
    const s0 = strataY(x, h, z) / PAVE.BED;
    const s = s0 + 0.28 * Math.sin(s0 * 1.3 + 0.7) + 0.1 * Math.sin(s0 * 3.1 + 2.1);
    const u = s - Math.floor(s);
    const r = Math.min(0.6, Math.max(0.15, (cell * slope) / PAVE.BED));
    const g = u < 1 - r ? 1 - r - u : smoothstep(1 - r, 1, u) * (1 - r);
    const ts = smoothstep(3, 1.2, cell);
    off += tw * PAVE.BED * PAVE.RISE * lerp((1 - r) * 0.5, g, ts);
  }
  return off;
}

/**
 * Ground height including the rock pavement: the pavement top over rock, else the
 * terrain. Use it to stand things (and the player) on rock ground.
 * @param {{heightAt: Function, normalAt: Function}} world
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function pavementTopAt(world, x, z) {
  const s = sampleTerrain(x, z);
  const h = s.h;
  // v2-props G0: the drawn LOD 0 mesh itself (standHeight.js). A cell is paved when one of
  // its corners is exposed; exposure changes by well under 0.7 over one 0.6 m cell, so a
  // point this far under the sand has no paved cell around it.
  if (s.rock - s.sandTop <= -1) return h;
  return Math.max(h, paveMeshY(x, z));
}

/**
 * v2-props: cheap pavement height for far queries (one terrain sample, no joints, no
 * lattice): the mean of the LOD 0 surface (lift, mean dome, half a plate step), which is
 * what the LOD 1 and 2 rings draw. Within 0.2 m of `pavementTopAt`.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function pavementMeanAt(x, z) {
  const s = sampleTerrain(x, z);
  const h = s.h;
  const e = s.rock - s.sandTop;
  if (e <= -0.3 || underCliff(x, z, h)) return h;
  const k = smoothstep(-0.3, 0.3, e);
  const dome = PAVE.DOME * (0.7 + 0.3 * Math.sin(x * 0.31 + z * 0.17) * Math.sin(z * 0.23 - x * 0.11));
  return Math.max(h, h + k * (PAVE.LIFT + 0.7 * dome + 0.5 * PAVE.STEP) - (1 - k) * PAVE.TUCK);
}

/** Formation shapes bucketed on a 256 m grid (each shape in every cell its apron reaches). */
const SHAPE_CELL = 256;
/** @type {FormationShape[]} */
const NO_SHAPES = [];
const shapeKey = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);

/**
 * Add a finished shape to a shape grid; stores its largest apron radius squared.
 * @param {Map<number, FormationShape[]>} grid
 * @param {FormationShape} shape
 */
export function shapeGridAdd(grid, shape) {
  let r = 0;
  for (const v of shape.rOut) r = Math.max(r, v);
  /** @type {any} */ (shape).rOutMax2 = r * r;
  const x0 = Math.floor((shape.spec.x - r) / SHAPE_CELL);
  const x1 = Math.floor((shape.spec.x + r) / SHAPE_CELL);
  const z0 = Math.floor((shape.spec.z - r) / SHAPE_CELL);
  const z1 = Math.floor((shape.spec.z + r) / SHAPE_CELL);
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      const k = shapeKey(ix, iz);
      let list = grid.get(k);
      if (!list) grid.set(k, (list = []));
      list.push(shape);
    }
  }
}

/**
 * Shapes whose apron may reach (x, z) (no allocation).
 * @param {Map<number, FormationShape[]>} grid
 * @param {number} x
 * @param {number} z
 * @returns {FormationShape[]}
 */
export function shapesAt(grid, x, z) {
  return grid.get(shapeKey(Math.floor(x / SHAPE_CELL), Math.floor(z / SHAPE_CELL))) ?? NO_SHAPES;
}

/**
 * v2-props G0: one LOD 0 pavement vertex at lattice point (ix * 0.6, iz * 0.6). The single
 * source of the LOD 0 surface: `buildPavementTile` builds its vertices with it and
 * `paveMeshY` (standHeight.js) interpolates the same values.
 * @param {number} ix
 * @param {number} iz
 * @param {((x: number, z: number) => boolean)|null} exclude landmark footprints (no pavement)
 * @param {{y: number, e: number}} out height and exposure (rock - sandTop, -1 when excluded)
 */
export function paveVertex(ix, iz, exclude, out) {
  const c = PAVE_CELL[0];
  const x = ix * c;
  const z = iz * c;
  const s = sampleTerrain(x, z);
  const h = s.h;
  let e = s.rock - s.sandTop;
  if (e > -0.6 && underCliff(x, z, h)) e = -1;
  if (exclude && e > -1 && exclude(x, z)) e = -1;
  // The slope neighbours are lattice points: cached, the same values for tile and query.
  const hx = latticeH(ix + 1, iz) - latticeH(ix - 1, iz);
  const hz = latticeH(ix, iz + 1) - latticeH(ix, iz - 1);
  const slope = Math.hypot(hx, hz) / (2 * c);
  const k = nearExclusion(x, z, 0, 4) ? 0 : smoothstep(-0.3, 0.3, e);
  out.y = h + paveOffset(x, z, h, slope, c) * k - (1 - k) * (PAVE.TUCK + paveTuckNoise(x, z));
  out.e = e;
}
setLatticeField((x, z) => sampleTerrain(x, z).h);

const FOOT_REACH = 7; // lattice steps (4.2 m)
const FOOT_RISE = 1.8;
let narrowsCx = NaN;
let narrowsCz = NaN;
let narrowsHere = false;
const NARROWS_W = new Float64Array(8);
/**
 * True on the strip at the foot of a canyon wall (and on its narrow benches) in the Narrows,
 * where no pavement is laid: a sheet of plates a few metres wide there was a smooth, raised, cloudy
 * ribbon with teeth climbing the wall. The terrain's own rock, sand and fallen blocks lie
 * there instead. Used by every pavement LOD and by the standing height, so they agree.
 */
function underCliff(x, z, h) {
  const cx = Math.floor(x / 48);
  const cz = Math.floor(z / 48);
  if (cx !== narrowsCx || cz !== narrowsCz) {
    narrowsCx = cx;
    narrowsCz = cz;
    narrowsHere = regionWeights((cx + 0.5) * 48, (cz + 0.5) * 48, NARROWS_W) === REGION_INDEX.narrows;
  }
  if (!narrowsHere) return false;
  const ix = Math.round(x / PAVE_CELL[0]);
  const iz = Math.round(z / PAVE_CELL[0]);
  const top = h + FOOT_RISE;
  return latticeH(ix + FOOT_REACH, iz) > top || latticeH(ix - FOOT_REACH, iz) > top || latticeH(ix, iz + FOOT_REACH) > top || latticeH(ix, iz - FOOT_REACH) > top;
}

/** v2-props B1.5: steepest heightfield slope a pavement cell is emitted on. */
const PAVE_MAX_SLOPE = STAND_MAX_SLOPE;

/**
 * Slope of a pavement cell: at LOD 0 from the bare lattice heights (as `paveMeshY` reads
 * them), at coarser LODs from the tile's own vertex heights.
 * @param {number} lod
 * @param {number} gi global lattice column of the cell's first corner (LOD 0)
 * @param {number} gj global lattice row
 * @param {Float64Array|Float32Array} yy tile heights with a one-vertex margin
 * @param {number} o index of the cell's first corner in yy
 * @param {number} V row stride of yy
 * @param {number} cell
 */
function paveCellSlope(lod, gi, gj, yy, o, V, cell) {
  let a;
  let b;
  let c;
  let d;
  if (lod === 0) {
    a = latticeH(gi, gj);
    b = latticeH(gi + 1, gj);
    c = latticeH(gi, gj + 1);
    d = latticeH(gi + 1, gj + 1);
  } else {
    a = yy[o];
    b = yy[o + 1];
    c = yy[o + V];
    d = yy[o + V + 1];
  }
  return Math.hypot((b - a + d - c) * 0.5, (c - a + d - b) * 0.5) / cell;
}
setPaveVertex(paveVertex);
const PV = { y: 0, e: 0 };

/**
 * True when any of a 9 x 9 grid of samples in pavement tile (tx, tz) is rock.
 * @param {{surfaceAt: Function}} world
 * @param {number} tx
 * @param {number} tz
 * @param {number} [T] tile size, metres
 * @returns {boolean}
 */
export function tileHasRock(world, tx, tz, T = PAVE_TILE[0]) {
  for (let j = 0; j <= 8; j++) {
    for (let i = 0; i <= 8; i++) {
      if (world.surfaceAt(tx * T + (i / 8) * T, tz * T + (j / 8) * T) === 'rock') return true;
    }
  }
  return false;
}

/**
 * @typedef {Object} MeshArrays
 * @property {Float32Array} position
 * @property {Float32Array} normal
 * @property {Float32Array} rock   aRock per vertex
 * @property {Float32Array} ao     aRockAO per vertex
 * @property {Uint32Array} index
 */

/**
 * Build the pavement of one tile (generator: yields every few rows so the caller can
 * time-slice; returns the arrays, or null when the tile has no rock). One welded grid that
 * follows the heightfield (`paveOffset` above it), so it never stands off canyon walls or
 * floats; plates, joints and terraces are relief of that surface. LOD 0: 0.6 m vertices on
 * 48 m tiles; 1: 1.5 m on 48 m tiles; 2: 4 m on 96 m tiles (raised over the heightfield's
 * finer curvature so the terrain mesh cannot poke through). A short skirt hangs from the
 * tile border to hide T-junction slivers between LODs.
 * @param {{heightAt: Function, normalAt: Function, surfaceAt: Function, regionAt: Function}} world
 * @param {number} tx tile index (in units of the LOD's tile size)
 * @param {number} tz
 * @param {number} lod 0..2
 * @param {(x: number, z: number) => boolean} [exclude] no pavement here (landmark footprints)
 * @returns {Generator<void, MeshArrays|null>}
 */
export function* buildPavementTile(world, tx, tz, lod, exclude) {
  const T = PAVE_TILE[lod];
  const cell = PAVE_CELL[lod];
  const n = Math.round(T / cell);
  const x0 = tx * T;
  const z0 = tz * T;
  // Samples with a one-vertex margin (slopes and normals across the border).
  const V = n + 3;
  const hh = new Float32Array(V * V);
  const ee = new Float32Array(V * V);
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < V; i++) {
      const s = sampleTerrain(x0 + (i - 1) * cell, z0 + (j - 1) * cell);
      hh[j * V + i] = s.h;
      ee[j * V + i] = s.rock - s.sandTop;
      if (ee[j * V + i] > -0.6 && underCliff(x0 + (i - 1) * cell, z0 + (j - 1) * cell, s.h)) ee[j * V + i] = -1;
      if (exclude && ee[j * V + i] > -1 && exclude(x0 + (i - 1) * cell, z0 + (j - 1) * cell)) ee[j * V + i] = -1;
    }
    if (j % 6 === 5) yield;
  }
  let any = false;
  for (let k = 0; k < ee.length && !any; k++) if (ee[k] > -0.05) any = true;
  if (!any) return null;
  // Coarse tiles: raise each vertex by the heightfield's bulge between vertices (sampled at
  // half spacing), so the coarse surface stays above the finer terrain mesh.
  const bulge = new Float32Array(V * V);
  if (lod === 2) {
    for (let j = 1; j < V - 1; j++) {
      for (let i = 1; i < V - 1; i++) {
        const x = x0 + (i - 1) * cell;
        const z = z0 + (j - 1) * cell;
        const h0 = hh[j * V + i];
        let b = 0;
        for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [-1, 0], [0, -1], [-1, -1], [1, -1], [-1, 1]]) {
          // (not across a cliff: there the middle stands metres over the mean of a rim and its
          // foot, and the lifted rim cells hung in the air over the edge)
          const h1 = hh[(j + dj) * V + i + di];
          if (Math.abs(h1 - h0) > 0.4 * cell) continue;
          const hm = hfHeightAt(x + di * cell * 0.5, z + dj * cell * 0.5);
          b = Math.max(b, hm - 0.5 * (h0 + h1));
        }
        bulge[j * V + i] = Math.min(1.5, b);
      }
      if (j % 4 === 3) yield;
    }
  }
  const yy = new Float32Array(V * V);
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < V; i++) {
      const o = j * V + i;
      const x = x0 + (i - 1) * cell;
      const z = z0 + (j - 1) * cell;
      const h = hh[o];
      const hx = hh[j * V + Math.min(V - 1, i + 1)] - hh[j * V + Math.max(0, i - 1)];
      const hz = hh[Math.min(V - 1, j + 1) * V + i] - hh[Math.max(0, j - 1) * V + i];
      const slope = Math.hypot(hx, hz) / (2 * cell);
      if (lod === 0) {
        // v2-props G0: the shared vertex function (standHeight.js answers from it).
        paveVertex(tx * n + i - 1, tz * n + j - 1, exclude ?? null, PV);
        yy[o] = PV.y;
        ee[o] = PV.e;
        continue;
      }
      const k = nearExclusion(x, z, 0, 4) ? 0 : smoothstep(-0.3, 0.3, ee[o]);
      yy[o] = h + bulge[o] + paveOffset(x, z, h, slope, cell) * k - (1 - k) * (PAVE.TUCK + paveTuckNoise(x, z));
    }
    if (j % 6 === 5) yield;
  }
  // Vertices of the tile (without the margin), normals from the welded surface.
  const W = n + 1;
  const skirtMax = 4 * n;
  const vcount = W * W + 2 * skirtMax;
  const position = new Float32Array(vcount * 3);
  const normal = new Float32Array(vcount * 3);
  const ao = new Float32Array(vcount * 4);
  const rock = new Float32Array(vcount * 4);
  const palette = paletteForRegion(world.regionAt(x0 + T / 2, z0 + T / 2).index);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const o = (j + 1) * V + i + 1;
      const v = j * W + i;
      const y = yy[o];
      position[v * 3] = x0 + i * cell;
      position[v * 3 + 1] = y;
      position[v * 3 + 2] = z0 + j * cell;
      const dx = (yy[o + 1] - yy[o - 1]) / (2 * cell);
      const dz = (yy[o + V] - yy[o - V]) / (2 * cell);
      const l = Math.hypot(dx, 1, dz);
      normal[v * 3] = -dx / l;
      normal[v * 3 + 1] = 1 / l;
      normal[v * 3 + 2] = -dz / l;
      // Convexity for edge wear (domed plate tops are convex, joints concave).
      const lap = (yy[o + 1] + yy[o - 1] + yy[o + V] + yy[o - V] - 4 * y) / (cell * cell);
      ao[v * 4] = clamp01(lap * 0.8);
      ao[v * 4 + 1] = Math.max(-1, Math.min(1, -lap * 1.5));
      ao[v * 4 + 2] = 10 + Math.max(-1, Math.min(2, ee[o])); // v2-props B1.1: exposure for the shader's drift sand
      ao[v * 4 + 3] = 0.8;
      rock[v * 4] = palette;
      rock[v * 4 + 1] = y - 2;
      rock[v * 4 + 2] = 1;
    }
  }
  yield;
  // Triangles where the rock is exposed; the skirt along the tile border.
  const idx = new Uint32Array(n * n * 6 + skirtMax * 6);
  let q = 0;
  // A cell is paved where rock is really out (at least two corners clearly exposed), not
  // wherever a bed lies just under a thin sand skin: those drapes made wide, smooth sheets
  // over dune flanks that read as concrete ramps and floating plates.
  const exposed = (i, j) => (ee[(j + 1) * V + i + 1] > -0.3 ? 1 : 0); // look-props P2: any corner near the surface; the tuck draws the edge
  const emit = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (exposed(i, j) + exposed(i + 1, j) + exposed(i, j + 1) + exposed(i + 1, j + 1) < 1) continue;
      // v2-props B1.5: no pavement draped over steep ground (heightfield slope over 0.7 at
      // the cell; LOD 0 reads the same lattice heights as paveMeshY, so stand and mesh agree).
      if (paveCellSlope(lod, tx * n + i, tz * n + j, yy, (j + 1) * V + i + 1, V, cell) > PAVE_MAX_SLOPE) continue;
      emit[j * n + i] = 1;
      const a = j * W + i;
      const b = a + 1;
      const c = a + W;
      const d = c + 1;
      // Split along the flatter diagonal (keeps joint grooves and ridges crisp).
      if (Math.abs(position[a * 3 + 1] - position[d * 3 + 1]) <= Math.abs(position[b * 3 + 1] - position[c * 3 + 1])) {
        idx[q++] = a;
        idx[q++] = c;
        idx[q++] = d;
        idx[q++] = a;
        idx[q++] = d;
        idx[q++] = b;
      } else {
        idx[q++] = a;
        idx[q++] = c;
        idx[q++] = b;
        idx[q++] = b;
        idx[q++] = c;
        idx[q++] = d;
      }
    }
  }
  let sv = W * W;
  const skirtEdge = (va, vb, nx, nz) => {
    const a2 = sv++;
    const b2 = sv++;
    for (const [src, dst] of [
      [va, a2],
      [vb, b2],
    ]) {
      position[dst * 3] = position[src * 3];
      position[dst * 3 + 1] = position[src * 3 + 1] - 0.35 - 0.04 * cell;
      position[dst * 3 + 2] = position[src * 3 + 2];
      normal[dst * 3] = nx;
      normal[dst * 3 + 1] = 0.3;
      normal[dst * 3 + 2] = nz;
      for (let c = 0; c < 4; c++) {
        ao[dst * 4 + c] = ao[src * 4 + c];
        rock[dst * 4 + c] = rock[src * 4 + c];
      }
      ao[dst * 4] = 0.6;
    }
    idx[q++] = va;
    idx[q++] = a2;
    idx[q++] = vb;
    idx[q++] = vb;
    idx[q++] = a2;
    idx[q++] = b2;
  };
  for (let k = 0; k < n; k++) {
    if (emit[k]) skirtEdge(k + 1, k, 0, -1);
    if (emit[(n - 1) * n + k]) skirtEdge(n * W + k, n * W + k + 1, 0, 1);
    if (emit[k * n]) skirtEdge(k * W, (k + 1) * W, -1, 0);
    if (emit[k * n + n - 1]) skirtEdge((k + 1) * W + n, k * W + n, 1, 0);
  }
  if (!q) return null;
  return { position: position.slice(0, sv * 3), normal: normal.slice(0, sv * 3), rock: rock.slice(0, sv * 4), ao: ao.slice(0, sv * 4), index: idx.slice(0, q) };
}

// ---------------------------------------------------------------------------------------
// Small rocks per chunk (pure)

// Densities per hectare by region (erg, kessamir, saltglass, ribs, ashen, narrows, tharn, emberfall).
const D_BOULDER_ROCK = [0.6, 3.0, 0.05, 0.3, 0, 1.5, 0.6, 0.1];
const D_BOULDER_SAND = [0.02, 1.0, 0.05, 0.3, 0, 1.5, 0.6, 0.1];
const BOULDER_SAND_NEAR = [80, 60, 0, 0, 0, 25, 0, 0];
const D_BLOCK = [0, 0, 0, 0, 2.0, 0, 0, 0];
const D_SCREE_TALUS = [0, 60, 0, 0, 80, 40, 5, 0];
const D_RUBBLE_ROCK = [140, 200, 0, 0, 220, 180, 60, 100];
const D_SLAB_ROCK = [1.0, 1.5, 0, 0, 0.5, 1.0, 0.3, 0.2];
const D_SALT_PLATE = [0, 0, 4, 0, 0, 0, 0, 0];
const D_CRYSTAL = [0, 0, 12, 0, 0, 0, 0, 0];

const LAYERS = [
  { id: 1, cell: 16 },
  { id: 2, cell: 18 },
  { id: 3, cell: 5 },
  { id: 4, cell: 6 },
  { id: 5, cell: 16 },
  { id: 6, cell: 20 },
  { id: 7, cell: 12 },
];

function weighted(table, w) {
  let s = 0;
  for (let r = 0; r < table.length; r++) s += w[r] * table[r];
  return s;
}

/**
 * Small rocks of scatter chunk (cx, cz): pure and deterministic (independent of visit
 * order, time and quality). Quality only filters by `priority`; records with a collider
 * (scale >= 1.2 m) have priority 0. Records: see `REC`.
 * @param {{heightAt: Function, normalAt: Function, surfaceAt: Function, rockDistance: Function, regionAt: Function}} world
 * @param {number} cx
 * @param {number} cz
 * @returns {Float32Array}
 */
export function generateChunk(world, cx, cz) {
  const gen = generateChunkSliced(world, cx, cz);
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

/**
 * Time-sliced form of `generateChunk` (yields every few candidates).
 * @param {object} world
 * @param {number} cx
 * @param {number} cz
 * @returns {Generator<void, Float32Array>}
 */
export function* generateChunkSliced(world, cx, cz) {
  const S = CONV.CHUNK;
  const out = [];
  const n = { x: 0, y: 1, z: 0 };
  const w = new Float64Array(8);
  const x0 = cx * S;
  const z0 = cz * S;
  let work = 0;
  for (const layer of LAYERS) {
    const cell = layer.cell;
    const per = S / cell;
    for (let j = 0; j < per; j++) {
      for (let i = 0; i < per; i++) {
        const gi = Math.round(x0 / cell) + i;
        const gj = Math.round(z0 / cell) + j;
        const rand = mulberry32(hash32(CONV.SEED, gi, gj, layer.id));
        const x = (gi + rand()) * cell;
        const z = (gj + rand()) * cell;
        const u = rand();
        if (++work % 48 === 0) yield;
        const small = layer.id === 3 || layer.id === 4;
        if (nearExclusion(x, z, small ? 9 : CONV.CAMP_CLEAR, small ? 6 : CONV.BEACON_CLEAR)) continue;
        const reg = world.regionAt(x, z);
        for (let r = 0; r < 8; r++) w[r] = reg.weights[r] ?? 0;
        const regionIndex = reg.index;
        const area = (cell * cell) / 10000;
        // Upper bound of this layer's density here; reject early.
        let dMax = 0;
        if (layer.id === 1) dMax = Math.max(weighted(D_BOULDER_ROCK, w), weighted(D_BOULDER_SAND, w));
        else if (layer.id === 2) dMax = weighted(D_SLAB_ROCK, w) + weighted(D_SALT_PLATE, w);
        else if (layer.id === 3) dMax = weighted(D_SCREE_TALUS, w);
        else if (layer.id === 4) dMax = weighted(D_RUBBLE_ROCK, w);
        else if (layer.id === 5) dMax = weighted(D_BLOCK, w);
        // Crystal clusters only in the salt patches (40% of the pan), 12 per hectare there.
        else if (layer.id === 7) dMax = weighted(D_CRYSTAL, w) / 0.4;
        else dMax = 0;
        if (u >= dMax * area) continue;
        const surf = world.surfaceAt(x, z);
        if (surf === 'water') continue;
        world.normalAt(x, z, n);
        const onRock = surf === 'rock';
        let type = ROCK_TYPE.BOULDER;
        let scale = 1;
        let tiltMax = 0.21;
        let align = rand() < 0.5;
        let palette = paletteForRegion(regionIndex);
        if (layer.id === 1) {
          if (n.y < 0.8) continue;
          const d = onRock ? weighted(D_BOULDER_ROCK, w) : weighted(D_BOULDER_SAND, w);
          if (u >= d * area) continue;
          const near = weighted(BOULDER_SAND_NEAR, w);
          if (!onRock && near > 0 && world.rockDistance(x, z) > near) continue;
          scale = 0.6 * Math.pow(8.3, Math.pow(rand(), 3));
        } else if (layer.id === 2) {
          const salt = weighted(D_SALT_PLATE, w);
          if (surf === 'salt' && u < salt * area && N2.simplex(x / 160, z / 160) > 0.1) {
            type = ROCK_TYPE.SLAB;
            palette = PALETTE.salt;
            scale = 1 + 2 * rand();
            tiltMax = 0.52;
            align = false;
          } else if (onRock && n.y > 0.85 && u < weighted(D_SLAB_ROCK, w) * area) {
            type = ROCK_TYPE.SLAB;
            scale = 1 + 3 * rand() * rand();
          } else continue;
        } else if (layer.id === 3) {
          if (n.y <= 0.55 || n.y >= 0.9) continue;
          // Talus zone: the ground rises more than 8 m within 15 m uphill.
          const gx = -n.x;
          const gz = -n.z;
          const gl = Math.hypot(gx, gz) || 1;
          const h0 = world.heightAt(x, z);
          const h1 = world.heightAt(x + (gx / gl) * 15, z + (gz / gl) * 15);
          if (h1 - h0 < 8) continue;
          type = ROCK_TYPE.SCREE;
          scale = 0.12 + 0.38 * rand() * rand();
        } else if (layer.id === 4) {
          if (!onRock || n.y < 0.8) continue;
          type = ROCK_TYPE.SCREE;
          scale = 0.15 + 0.45 * rand() * rand();
        } else if (layer.id === 5) {
          if (n.y < 0.75) continue;
          type = ROCK_TYPE.BLOCK;
          scale = 0.8 + 3.2 * Math.pow(rand(), 2.5);
        } else if (layer.id === 7) {
          if (surf !== 'salt' || N2.simplex(x / 160, z / 160) <= 0.1) continue;
          type = ROCK_TYPE.CRYSTAL;
          palette = PALETTE.salt;
          scale = 0.12 + 0.25 * rand();
          align = false;
          tiltMax = 0.4;
        }
        const variant = Math.floor(rand() * VARIANTS[type]);
        const base = onRock ? pavementTopAt(world, x, z) : world.heightAt(x, z);
        const sink = onRock ? 0.05 + 0.1 * rand() : 0.2 + 0.25 * rand();
        const yaw = rand() * TAU;
        let tx = (rand() * 2 - 1) * tiltMax * 0.5;
        let tz = (rand() * 2 - 1) * tiltMax * 0.5;
        if (align) {
          tx += Math.atan2(n.z, n.y);
          tz += Math.atan2(-n.x, n.y);
        }
        const priority = scale >= 1.2 ? 0 : rand();
        if (type === ROCK_TYPE.SLAB && palette === PALETTE.salt) {
          // Pressure ridge: two plates tilted 10..30 degrees, leaning on each other.
          const th = 0.17 + 0.35 * rand();
          const d = scale * 0.32;
          const lx = Math.sin(yaw) * d;
          const lz = Math.cos(yaw) * d;
          const lift = Math.sin(th) * scale * 0.3;
          out.push(type, variant, x + lx, base - 0.04 + lift, z + lz, yaw, th, 0, scale, priority, palette, base);
          out.push(type, (variant + 1) % VARIANTS[type], x - lx, base - 0.04 + lift, z - lz, yaw, -th, 0, scale * (0.85 + 0.2 * rand()), priority, palette, base);
          continue;
        }
        out.push(type, variant, x, base - sink * scale * 0.6, z, yaw, tx, tz, scale, priority, palette, base);
      }
    }
  }
  yield* cliffFootRubble(world, x0, z0, out);
  return new Float32Array(out);
}

/** Chance of a fall of rock per 3.2 m cell at a terrain cliff's foot, by region (as above). */
const FOOT_RUBBLE = [0, 0, 0, 0, 0, 1, 0, 0];
const FOOT_CELL = 3.2;
const FOOT_BLOCK = 16;

/**
 * Broken rock at the foot (and on the benches) of the terrain's own cliffs in the Narrows: small
 * falls of angular blocks close under the wall, thinning out away from it, bare stretches in
 * between. All under the collider size (1.2 m), so walking is unchanged. Pure, like the layers.
 * @param {object} world
 * @param {number} x0 chunk min corner, metres
 * @param {number} z0
 * @param {number[]} out records are appended
 */
function* cliffFootRubble(world, x0, z0, out) {
  const mid = world.regionAt(x0 + CONV.CHUNK / 2, z0 + CONV.CHUNK / 2);
  let any = false;
  for (let r = 0; r < 8; r++) if (FOOT_RUBBLE[r] && (mid.weights[r] ?? 0) > 0) any = true;
  if (!any) return;
  const n = { x: 0, y: 1, z: 0 };
  const per = Math.round(FOOT_BLOCK / FOOT_CELL);
  let work = 0;
  for (let bj = 0; bj < CONV.CHUNK / FOOT_BLOCK; bj++) {
    for (let bi = 0; bi < CONV.CHUNK / FOOT_BLOCK; bi++) {
      if (++work % 8 === 0) yield;
      // Blocks with no cliff in or beside them cost nine heights and nothing else.
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < 9; k++) {
        const h = world.heightAt(x0 + (bi - 0.25 + 0.75 * (k % 3)) * FOOT_BLOCK, z0 + (bj - 0.25 + 0.75 * Math.floor(k / 3)) * FOOT_BLOCK);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
      if (hi - lo < 5) continue;
      yield;
      for (let c = 0; c < per * per; c++) {
        const gi = Math.round((x0 + bi * FOOT_BLOCK) / FOOT_CELL) + (c % per);
        const gj = Math.round((z0 + bj * FOOT_BLOCK) / FOOT_CELL) + Math.floor(c / per);
        const rand = mulberry32(hash32(CONV.SEED, gi, gj, 8));
        const x = (gi + rand()) * FOOT_CELL;
        const z = (gj + rand()) * FOOT_CELL;
        const reg = world.regionAt(x, z);
        for (let r = 0; r < 8; r++) FOOT_W[r] = reg.weights[r] ?? 0;
        if (rand() >= weighted(FOOT_RUBBLE, FOOT_W) * smoothstep(-0.7, 0.1, N2.simplex(x / 26, z / 26))) continue;
        if (nearExclusion(x, z, CONV.CAMP_CLEAR, CONV.BEACON_CLEAR)) continue;
        // Under a wall: the ground stands 2.5 m higher somewhere within a reach that is mostly short.
        const reach = 2.4 + 5.5 * rand() * rand();
        const h0 = world.heightAt(x, z);
        const a0 = rand() * TAU;
        let wall = false;
        for (let k = 0; k < 6 && !wall; k++) wall = world.heightAt(x + Math.cos(a0 + (k * TAU) / 6) * reach, z + Math.sin(a0 + (k * TAU) / 6) * reach) > h0 + 2.5;
        if (!wall) continue;
        const count = 5 + Math.floor(9 * rand());
        const near = 1 - reach / 9;
        for (let s = 0; s < count; s++) {
          const a = rand() * TAU;
          const d = s === 0 ? 0 : 0.5 + 1.8 * rand();
          const px = x + Math.cos(a) * d;
          const pz = z + Math.sin(a) * d;
          const big = s === 0 ? 0.45 + 0.7 * rand() * (0.4 + 0.6 * near) : 0.16 + 0.5 * rand() * rand();
          const variant = rand();
          const sink = rand();
          const yaw = rand() * TAU;
          const tx = (rand() - 0.5) * 0.5;
          const tz = (rand() - 0.5) * 0.5;
          const tint = 0.38 * rand(); // (value of the block: aRock.x carries it as a fraction)
          const priority = rand();
          world.normalAt(px, pz, n);
          if (n.y < 0.8) continue;
          const surf = world.surfaceAt(px, pz);
          if (surf === 'water') continue;
          const type = big > 0.3 ? ROCK_TYPE.BLOCK : ROCK_TYPE.SCREE;
          const base = surf === 'rock' ? pavementTopAt(world, px, pz) : world.heightAt(px, pz);
          out.push(type, Math.floor(variant * VARIANTS[type]), px, base - (0.1 + 0.2 * sink) * big * 0.6, pz, yaw, tx, tz, big, priority, paletteForRegion(reg.index) + tint, base);
        }
      }
    }
  }
}
const FOOT_W = new Float64Array(8);

// ---------------------------------------------------------------------------------------
// Landmarks: formations and arches (pure planning, sliced geometry)

/**
 * @typedef {Object} FormationSpec
 * @property {'butte'|'spire'|'fin'|'tower'|'arch'} kind
 * @property {number} x
 * @property {number} z
 * @property {number} r         mean cliff radius (arch: half span), metres
 * @property {number} height    metres above the base
 * @property {number} stretch   footprint elongation
 * @property {number} yaw
 * @property {number} seed
 * @property {number} palette
 * @property {boolean} wrap     encloses a heightfield butte
 * @property {number} [ter]     heightfield butte relief (wrap)
 * @property {number[][]} [rivals] neighbouring wraps [x, z, radius] (wrap)
 */

// Heightfield butte lattice (mirrors heightfield.js kessamirRock; verified by sampling).
const HF_BUTTE_SEED = 0x510e527f;
const HF_BUTTE_CELL = 460;

/** Landmark kinds per region: [probability per 700 m cell, kind weights]. */
const FREE_FORMATIONS = {
  [REGION_INDEX.kessamir]: { p: 0.75, kinds: ['spire', 'fin', 'fin', 'tower', 'butte'] },
  [REGION_INDEX.ashen]: { p: 0.7, kinds: ['butte', 'butte', 'tower', 'spire'] },
  [REGION_INDEX.narrows]: { p: 0.6, kinds: ['fin', 'spire', 'tower', 'fin'] },
  [REGION_INDEX.emberfall]: { p: 0.35, kinds: ['tower', 'spire'] },
};
const ARCH_REGIONS = { [REGION_INDEX.kessamir]: 0.8, [REGION_INDEX.narrows]: 0.2 };
/** Landmarks other than horizon wraps stay this far inside the chart edge, metres. */
const CHART_MARGIN = 150;

/**
 * True when the ground is exposed rock at (x, z) and on a ring of `n` points at radius r
 * (formations stand on rock so the horn rule, the Waker and the map see them as rock).
 */
function rockAround(world, x, z, r, n = 10) {
  if (world.surfaceAt(x, z) !== 'rock') return false;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU;
    if (world.surfaceAt(x + Math.cos(a) * r, z + Math.sin(a) * r) !== 'rock') return false;
  }
  return true;
}

/**
 * Sites other packages reserve (bloom fields, ruins, wrecks, rib naves): `{x, z, r}`.
 * Empty until those packages publish their lists; set with `setLandmarkExclusions`.
 * @type {{x: number, z: number, r: number}[]}
 */
const EXCLUSIONS = [];

/**
 * Register sites that landmarks must keep clear of (call before the rock system starts).
 * @param {{x: number, z: number, r: number}[]} list
 */
export function setLandmarkExclusions(list) {
  EXCLUSIONS.length = 0;
  for (const e of list) EXCLUSIONS.push({ x: e.x, z: e.z, r: e.r });
}

/**
 * Plan every landmark of the chart (generator, yields often). Pure and deterministic.
 * Free formations and arches stand on exposed rock inside the chart; wraps follow the
 * heightfield buttes (a short way past the chart edge for the horizon).
 * @param {{heightAt: Function, normalAt: Function, surfaceAt: Function, regionAt: Function}} world
 * @returns {Generator<void, FormationSpec[]>}
 */
export function* planLandmarks(world) {
  /** @type {FormationSpec[]} */
  const specs = [];
  const n = { x: 0, y: 1, z: 0 };
  const inner = CHART_HALF - CHART_MARGIN;
  const clear = (x, z, r) => {
    if (nearExclusion(x, z, 650 + r, 160 + r)) return false;
    for (const e of EXCLUSIONS) if (Math.hypot(x - e.x, z - e.z) < e.r + r + 40) return false;
    for (const s of specs) {
      const rr = (s.kind === 'arch' ? s.r : s.r * s.stretch) * 1.5 + r + 60;
      if (Math.hypot(s.x - x, s.z - z) < rr) return false;
    }
    return true;
  };
  // 1. Wrap the heightfield's Kessamir buttes.
  const half = CHART_HALF + 300;
  const cmax = Math.ceil(half / HF_BUTTE_CELL);
  for (let iz = -cmax; iz <= cmax; iz++) {
    for (let ix = -cmax; ix <= cmax; ix++) {
      if (hash2(ix, iz, HF_BUTTE_SEED) > 0.55) continue;
      const bx = (ix + 0.2 + 0.6 * hash2(ix, iz, HF_BUTTE_SEED + 1)) * HF_BUTTE_CELL;
      const bz = (iz + 0.2 + 0.6 * hash2(ix, iz, HF_BUTTE_SEED + 2)) * HF_BUTTE_CELL;
      if (Math.abs(bx) > half || Math.abs(bz) > half) continue;
      const reg = world.regionAt(bx, bz);
      const wK = reg.weights[REGION_INDEX.kessamir] ?? 0;
      if (wK < 0.2) continue;
      const R = 45 + 110 * hash2(ix, iz, HF_BUTTE_SEED + 3);
      const ang = hash2(ix, iz, HF_BUTTE_SEED + 5) * Math.PI;
      const stretch = 1 + 0.9 * hash2(ix, iz, HF_BUTTE_SEED + 6);
      // Verify the butte stands out of the ground.
      const hc = world.heightAt(bx, bz);
      const far = R * stretch * 2.6 + 60;
      let floor = Infinity;
      for (let k = 0; k < 12; k++) floor = Math.min(floor, world.heightAt(bx + Math.cos((k / 12) * TAU) * far, bz + Math.sin((k / 12) * TAU) * far));
      yield;
      if (hc - floor < 12) continue;
      if (nearExclusion(bx, bz, 400 + R, 140 + R)) continue;
      const seed = hash32(CONV.SEED, ix, iz, 31);
      specs.push({ kind: 'butte', x: bx, z: bz, r: R, height: 0, stretch, yaw: ang, seed, palette: PALETTE.kessamir, wrap: true, ter: hc - floor });
    }
  }
  // Neighbouring wraps share the ground between them by relative distance.
  for (const a of specs) {
    a.rivals = specs.filter((b) => b !== a && Math.hypot(a.x - b.x, a.z - b.z) < 1200).map((b) => [b.x, b.z, b.r * b.stretch]);
  }
  // 2. Free-standing spires, fins, towers and buttes, on rock, up to four tries per cell.
  const FC = 700;
  const fmax = Math.ceil(inner / FC);
  for (let iz = -fmax; iz <= fmax; iz++) {
    for (let ix = -fmax; ix <= fmax; ix++) {
      const rand = mulberry32(hash32(CONV.SEED, ix, iz, 41));
      const u = rand();
      for (let tryN = 0; tryN < 6; tryN++) {
        const x = (ix + 0.1 + 0.8 * rand()) * FC;
        const z = (iz + 0.1 + 0.8 * rand()) * FC;
        const kindU = rand();
        const sizeU = [rand(), rand(), rand(), rand()];
        if (Math.abs(x) > inner || Math.abs(z) > inner) continue;
        const reg = world.regionAt(x, z);
        const rule = FREE_FORMATIONS[reg.index];
        if (!rule || u >= rule.p || (reg.weights[reg.index] ?? 0) < 0.55) continue;
        world.normalAt(x, z, n);
        if (n.y < 0.75) continue;
        const kind = rule.kinds[Math.floor(kindU * rule.kinds.length)];
        let r;
        let height;
        let stretch = 1 + 0.3 * sizeU[0];
        if (kind === 'spire') {
          r = 16 + 22 * sizeU[1];
          height = 90 + 170 * sizeU[2];
        } else if (kind === 'fin') {
          r = 16 + 14 * sizeU[1];
          stretch = 2.6 + 2 * sizeU[0];
          height = 80 + 110 * sizeU[2];
        } else if (kind === 'tower') {
          r = 24 + 26 * sizeU[1];
          height = 100 + 160 * sizeU[2];
        } else {
          r = 45 + 50 * sizeU[1];
          stretch = 1 + 0.6 * sizeU[0];
          height = 80 + 100 * sizeU[2];
        }
        yield;
        if (!rockAround(world, x, z, r * stretch * 1.1)) continue;
        if (!clear(x, z, r * stretch)) continue;
        const palette = reg.index === REGION_INDEX.ashen ? PALETTE.ashen : paletteForRegion(reg.index);
        specs.push({ kind, x, z, r, height, stretch, yaw: sizeU[3] * Math.PI, seed: hash32(CONV.SEED, ix, iz, 43 + tryN), palette, wrap: false });
        break;
      }
    }
  }
  // 3. Arches (fins with a window), on rock, several tries per 700 m cell.
  const AC = 700;
  const amax = Math.ceil(inner / AC);
  for (let iz = -amax; iz <= amax; iz++) {
    for (let ix = -amax; ix <= amax; ix++) {
      const rand = mulberry32(hash32(CONV.SEED, ix, iz, 51));
      const u = rand();
      for (let tryN = 0; tryN < 5; tryN++) {
        const x = (ix + 0.1 + 0.8 * rand()) * AC;
        const z = (iz + 0.1 + 0.8 * rand()) * AC;
        const span = 30 + 26 * rand();
        const yaw = rand() * Math.PI;
        const hU = rand();
        if (Math.abs(x) > inner || Math.abs(z) > inner) continue;
        const reg = world.regionAt(x, z);
        const p = ARCH_REGIONS[reg.index];
        if (!p || u >= p || (reg.weights[reg.index] ?? 0) < 0.5) continue;
        yield;
        if (!rockAround(world, x, z, span * 0.5 + 12, 12)) continue;
        if (!clear(x, z, span * 0.6 + 20)) continue;
        specs.push({ kind: 'arch', x, z, r: span * 0.5, height: 24 + 22 * hU, stretch: 1, yaw, seed: hash32(CONV.SEED, ix, iz, 53 + tryN), palette: paletteForRegion(reg.index), wrap: false });
        break;
      }
    }
  }
  return specs;
}
const WRAP_ANGLES = 128;
const TIER_RES = 256;
/** Relief fractions of a heightfield butte at which its outline is recorded (wraps). */
const ENCL_LEVELS = [0.0, 0.2, 0.4, 0.6, 0.75, 0.88, 0.97];

/**
 * @typedef {Object} JointSet  one family of vertical joints cutting a formation
 * @property {number} dx  unit normal of the joint planes (x)
 * @property {number} dz  unit normal of the joint planes (z)
 * @property {number} s   spacing, metres
 * @property {number} o   phase, metres
 * @property {number} seed
 */

/**
 * @typedef {Object} FormationShape  per-formation data shared by all LODs
 * @property {FormationSpec} spec
 * @property {Float32Array} plan     base plan outline radius at TIER_RES uniform angles
 * @property {JointSet[]} joints     vertical joint families (slots, chimneys, pillars)
 * @property {number[][]} pins       crown pinnacles [x, z, radius, height]
 * @property {number} erosion        recess of soft beds behind hard ones, metres
 * @property {Float32Array[]|null} encl  wraps: heightfield butte outline per ENCL_LEVELS
 * @property {number} floor         wraps: ground level around the heightfield butte
 * @property {number} peak          wraps: heightfield butte relief
 * @property {Float32Array} rWall   wall radius at the talus top, per WRAP_ANGLES angle
 * @property {Float32Array} rIn     talus apron inner edge (inside the wall) per angle
 * @property {Float32Array} rOut    talus apron outer radius per angle
 * @property {Float32Array} talus   talus top height above the cliff-foot ground per angle
 * @property {Float32Array} gBase   ground height at the cliff foot per angle
 * @property {Float32Array} block   collider radius per angle
 * @property {number} baseY         lowest ground at the cliff foot
 * @property {number} topY          top of the cliffs
 * @property {number} height        topY - baseY
 * @property {Float32Array} talusRecs fallen blocks (REC layout)
 */

/** Periodic linear interpolation of a per-angle table. */
function angLerp(tab, phi) {
  const n = tab.length;
  let t = (phi / TAU) * n;
  t -= Math.floor(t / n) * n;
  const i = Math.floor(t);
  const f = t - i;
  return tab[i % n] * (1 - f) + tab[(i + 1) % n] * f;
}

/** Larger of the two table entries around phi (conservative outline). */
function angMax(tab, phi) {
  const n = tab.length;
  let t = (phi / TAU) * n;
  t -= Math.floor(t / n) * n;
  const i = Math.floor(t);
  return Math.max(tab[i % n], tab[(i + 1) % n]);
}

/**
 * Outline radius table of a star-shaped polygon (vertices sorted by angle): straight
 * faces and sharp corners in plan, like jointed rock.
 * @param {number[]} ang vertex angles, increasing, within [0, 2pi)
 * @param {number[]} rad vertex radii
 * @returns {Float32Array} TIER_RES radii
 */
function polygonTable(ang, rad) {
  const n = ang.length;
  const out = new Float32Array(TIER_RES);
  const px = ang.map((a, i) => Math.cos(a) * rad[i]);
  const pz = ang.map((a, i) => Math.sin(a) * rad[i]);
  for (let k = 0; k < TIER_RES; k++) {
    const th = (k / TIER_RES) * TAU;
    const dx = Math.cos(th);
    const dz = Math.sin(th);
    let best = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ex = px[j] - px[i];
      const ez = pz[j] - pz[i];
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = (px[i] * ez - pz[i] * ex) / den;
      const u = (px[i] * dz - pz[i] * dx) / den;
      if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.max(best, t);
    }
    out[k] = best;
  }
  return out;
}

/** Ellipse radius at angle phi (semi-axes r*stretch along yaw, r across). */
function ellipseR(r, stretch, yaw, phi) {
  const al = phi - yaw;
  const ca = Math.cos(al) / stretch;
  const sa = Math.sin(al);
  return r / Math.sqrt(ca * ca + sa * sa);
}

/** Radius that keeps a wrap outside its heightfield butte at height y (0 above it). */
function enclosureR(shape, phi, y) {
  if (!shape.encl) return 0;
  const rel = (y - shape.floor) / Math.max(1, shape.peak);
  const L = ENCL_LEVELS;
  if (rel >= L[L.length - 1] + 0.08) return 0;
  let r;
  // The lowest fifth of the heightfield butte (its foot slopes) stays terrain under the apron.
  if (rel <= 0.2) r = angMax(shape.encl[1], phi);
  else if (rel >= L[L.length - 1]) r = angMax(shape.encl[L.length - 1], phi) * (1 - (rel - L[L.length - 1]) / 0.08);
  else {
    let i = 0;
    while (L[i + 1] < rel) i++;
    r = angMax(shape.encl[i], phi);
  }
  return r > 0 ? r * 1.03 + 2.5 : 0;
}

/**
 * Plan profile: how the outline scales with relative height, per kind. Walls are near
 * vertical; spires taper; fins thin upward. No stacked setbacks (ledges come from the
 * beds, notches and chimneys from the joints).
 */
function profileScale(kind, hn) {
  if (kind === 'spire') return 1 - 0.6 * Math.pow(clamp01(hn), 1.25);
  // A slope-forming pedestal under the cliff (stepped by the beds), then the cliff.
  const ped = (h0, k) => (hn < h0 ? 1 + k * Math.pow(1 - hn / h0, 1.6) : 1);
  if (kind === 'fin') return (1 - 0.32 * Math.pow(clamp01(hn), 1.5)) * ped(0.2, 0.3);
  if (kind === 'tower') return (1 - 0.12 * hn) * ped(0.25, 0.28);
  return (1 - 0.04 * hn) * ped(0.33, 0.4);
}

/** Ledge hardness at a world point (cliff-forming units weigh more than single beds). */
function ledgeHardness(palette, x, y, z) {
  const hd = hardnessAt(palette, x, y, z);
  return 0.6 * hd.macro + 0.4 * hd.fine;
}

/**
 * Wall radius of a formation at angle phi and height y without joints and noise: plan x
 * profile, minus the recess of soft beds. Used for colliders and the talus apron.
 */
function wallRadius(shape, phi, y) {
  const { spec } = shape;
  const hn = clamp01((y - shape.baseY) / shape.height);
  const R = angLerp(shape.plan, phi) * profileScale(spec.kind, hn);
  const x = spec.x + Math.cos(phi) * R;
  const z = spec.z + Math.sin(phi) * R;
  const recess = shape.erosion * (1 - ledgeHardness(spec.palette, x, y, z));
  return Math.max(R - recess, enclosureR(shape, phi, y));
}

/**
 * Shape a formation: angular plan, joint families, crown pinnacles, heightfield enclosure
 * (wraps), talus apron, collider outline and fallen blocks. Generator (heightfield
 * sampling is sliced).
 * @param {{heightAt: Function}} world
 * @param {FormationSpec} spec
 * @returns {Generator<void, FormationShape>}
 */
export function* shapeFormation(world, spec) {
  const A = WRAP_ANGLES;
  const rand = mulberry32(spec.seed);
  const rIn = new Float32Array(A);
  const rWall = new Float32Array(A);
  const rOut = new Float32Array(A);
  const gBase = new Float32Array(A);
  const talus = new Float32Array(A);
  const block = new Float32Array(A);
  const nz = createNoise(spec.seed);
  let encl = null;
  let floor = 0;
  let peak = 0;
  let baseR;
  if (spec.wrap) {
    const reach = spec.r * spec.stretch * 2.4 + 60;
    const ring = [];
    for (let k = 0; k < 16; k++) ring.push(world.heightAt(spec.x + Math.cos((k / 16) * TAU) * reach, spec.z + Math.sin((k / 16) * TAU) * reach));
    ring.sort((a, b) => a - b);
    floor = ring[5];
    let top = world.heightAt(spec.x, spec.z);
    for (let k = 0; k < 24; k++) {
      for (let q = 1; q <= 6; q++) {
        const r = (q / 6) * spec.r * spec.stretch;
        top = Math.max(top, world.heightAt(spec.x + Math.cos((k / 24) * TAU) * r, spec.z + Math.sin((k / 24) * TAU) * r));
      }
    }
    peak = top - floor;
    encl = ENCL_LEVELS.map(() => new Float32Array(A));
    for (let k = 0; k < A; k++) {
      const ph = (k / A) * TAU;
      const c = Math.cos(ph);
      const s = Math.sin(ph);
      // March out from the centre over the ground this butte owns (closer, relative to
      // size, than to any neighbouring wrap); each level keeps its farthest crossing.
      const own = spec.r * spec.stretch;
      let inside = 0;
      for (let r = 2; r <= reach && r - inside < 30; r += 3) {
        const px = spec.x + c * r;
        const pz = spec.z + s * r;
        let owned = true;
        for (const [ox, oz, oR] of spec.rivals ?? []) if (Math.hypot(px - ox, pz - oz) / oR < r / own) owned = false;
        if (!owned) break;
        const rel = (world.heightAt(px, pz) - floor) / peak;
        if (rel >= 0.12) inside = r;
        for (let l = 0; l < ENCL_LEVELS.length; l++) if (rel >= Math.max(ENCL_LEVELS[l], 2 / peak)) encl[l][k] = r;
      }
      yield;
    }
    // Base outline: the mid-height outline of the heightfield butte, median-filtered and
    // kept near the butte's ellipse (ridges running off it are left to the enclosure).
    const raw = new Float32Array(A);
    for (let k = 0; k < A; k++) {
      const ph = (k / A) * TAU;
      const el = ellipseR(spec.r, spec.stretch, spec.yaw, ph);
      raw[k] = Math.min(1.6 * el, Math.max(0.55 * el, encl[2][k] || encl[3][k] || encl[1][k] || el));
    }
    const mid = new Float32Array(A);
    for (let k = 0; k < A; k++) {
      const w = [];
      for (let d = -4; d <= 4; d++) w.push(raw[(k + d + A) % A]);
      w.sort((a, b) => a - b);
      mid[k] = w[4];
    }
    let mean = 0;
    for (let k = 0; k < A; k++) mean += mid[k] / A;
    baseR = (phi) => angLerp(mid, phi) * 1.06 + 4;
    spec.height = Math.min(280, Math.max(peak * 1.2 + 15, 80 + 170 * Math.pow(rand(), 1.4), mean * 0.9));
  } else {
    const lobe = (ph) => 1 + 0.12 * nz.simplex(Math.cos(ph) * 1.3 + 4, Math.sin(ph) * 1.3);
    baseR = (phi) => ellipseR(spec.r, spec.stretch, spec.yaw, phi) * lobe(phi);
  }
  // Angular plan outline (straight faces, sharp re-entrant and salient corners).
  const nv = spec.kind === 'fin' ? 14 + Math.floor(rand() * 6) : spec.kind === 'spire' ? 9 + Math.floor(rand() * 5) : 16 + Math.floor(rand() * 12);
  const ang = [];
  for (let i = 0; i < nv; i++) ang.push(((i + 0.5 + (rand() - 0.5) * 0.7) / nv) * TAU);
  const plan = polygonTable(
    ang,
    // Jagged plan: buttresses and bays at 15..60 m on top of the angular outline.
    ang.map((a) => baseR(a) * (1 + 0.1 * nz.simplex(Math.cos(a) * 2.2 + 9, Math.sin(a) * 2.2) + 0.07 * nz.simplex(Math.cos(a) * 7 - 3, Math.sin(a) * 7) + 0.08 * (rand() - 0.5)) * (spec.wrap ? 1.04 : 0.9 + 0.2 * rand())),
  );
  // Two vertical joint sets 60..90 degrees apart (fins: one set along the fin).
  const j0 = spec.yaw + (rand() - 0.5) * 0.3;
  const j1 = j0 + (Math.PI / 3 + (Math.PI / 6) * rand()) * (rand() < 0.5 ? 1 : -1);
  const size = spec.r * Math.sqrt(spec.stretch);
  const sp = spec.kind === 'spire' ? 7 + 5 * rand() : spec.kind === 'fin' ? 8 + 6 * rand() : Math.min(20, 8 + size * 0.08 + 6 * rand());
  const joints = [
    { dx: Math.cos(j0 + Math.PI / 2), dz: Math.sin(j0 + Math.PI / 2), s: sp * 1.15, o: rand() * 50, seed: hash32(spec.seed, 1, 0, 61) },
    { dx: Math.cos(j1), dz: Math.sin(j1), s: sp, o: rand() * 50, seed: hash32(spec.seed, 2, 0, 61) },
  ];
  const erosion = spec.kind === 'spire' ? 1 + 1.2 * rand() : spec.kind === 'fin' ? 1.4 + 1.2 * rand() : 3.5 + 4 * rand();
  // Ground at the wall foot and the talus apron per angle.
  const shapeTmp = /** @type {FormationShape} */ (/** @type {unknown} */ ({ spec, plan, encl, floor, peak, erosion, baseY: 0, height: 1 }));
  let baseY = Infinity;
  for (let k = 0; k < A; k++) {
    const ph = (k / A) * TAU;
    const r = Math.max(angLerp(plan, ph) * profileScale(spec.kind, 0), enclosureR(shapeTmp, ph, floor + 0.2 * peak));
    gBase[k] = world.heightAt(spec.x + Math.cos(ph) * r, spec.z + Math.sin(ph) * r);
    baseY = Math.min(baseY, gBase[k]);
  }
  const topY = baseY + spec.height;
  shapeTmp.baseY = baseY;
  shapeTmp.height = spec.height;
  // Crown pinnacles (silhouette that reads through haze).
  const pins = [];
  if (spec.kind === 'butte' || spec.kind === 'tower') {
    const np = Math.floor(rand() * (spec.kind === 'tower' ? 3 : 4));
    for (let i = 0; i < np; i++) {
      const pa = rand() * TAU;
      const pr = angLerp(plan, pa) * profileScale(spec.kind, 1) * (0.55 + 0.35 * rand());
      pins.push([spec.x + Math.cos(pa) * pr, spec.z + Math.sin(pa) * pr, 4 + 7 * rand(), 6 + 16 * rand()]);
    }
  }
  const talusMean = Math.min(40, Math.max(7, spec.height * (spec.kind === 'spire' ? 0.08 : 0.15)));
  for (let k = 0; k < A; k++) {
    const ph = (k / A) * TAU;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    talus[k] = talusMean * (0.6 + 0.8 * (0.5 + 0.5 * nz.simplex(c * 1.7 + 20, s * 1.7)));
    rWall[k] = wallRadius(shapeTmp, ph, gBase[k] + talus[k]);
    rIn[k] = Math.max(1, rWall[k] - 3 - 0.06 * rWall[k]);
    const terr = encl ? encl[1][k] + 6 : 0;
    rOut[k] = Math.max(terr, rWall[k] + talus[k] * (spec.kind === 'spire' ? 1.5 + 0.4 * rand() : 1.9 + 0.6 * rand()));
  }
  // Smooth the apron edges around the formation (no radial creases).
  for (const tab of [rOut, talus]) {
    for (let pass = 0; pass < 3; pass++) {
      const src = tab.slice();
      for (let k = 0; k < A; k++) {
        let sum = 0;
        for (let d = -3; d <= 3; d++) sum += src[(k + d + A) % A];
        tab[k] = sum / 7;
      }
    }
  }
  for (let k = 0; k < A; k++) {
    rWall[k] = wallRadius(shapeTmp, (k / A) * TAU, gBase[k] + talus[k]);
    rIn[k] = Math.max(1, rWall[k] - 3 - 0.06 * rWall[k]);
    rOut[k] = Math.max(rOut[k], rWall[k] + 6);
  }
  yield;
  const shape = /** @type {FormationShape} */ ({ spec, plan, joints, pins, erosion, encl, floor, peak, rIn, rWall, rOut, talus, gBase, block, baseY, topY, height: topY - baseY, talusRecs: new Float32Array(0) });
  // Collider outline: the wall at walking height, or the apron where it stands more than
  // 0.8 m proud of the ground.
  for (let k = 0; k < A; k++) {
    const ph = (k / A) * TAU;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    let rb = 0;
    for (const dy of [0.5, 1.5, 3]) rb = Math.max(rb, wallRadius(shape, ph, gBase[k] + talus[k] + dy));
    for (let t = 0.05; t <= 1; t += 0.1) {
      const r = lerp(rIn[k], rOut[k], t);
      if (r <= rb) continue;
      const g = world.heightAt(spec.x + c * r, spec.z + s * r);
      if (skirtSurfaceY(world, shape, ph, r) - g > 0.8) rb = r;
    }
    block[k] = rb;
    if (k % 16 === 15) yield;
  }
  shape.talusRecs = yield* placeTalus(world, shape, rand);
  return shape;
}

/** Deepest gully between apron fans (times min(1.5, height / 150)), metres. */
const APRON_GULLY_MAX = 1.8;

/**
 * v2-props M1 6.3: debris fans of a formation's apron, cached on the shape: per fan its
 * apex angle, angular half width at the toe and height. Pure (seeded by the formation).
 * @param {FormationShape} shape
 * @returns {Float32Array} [phi, halfWidth, height] per fan
 */
export function apronFans(shape) {
  const s = /** @type {any} */ (shape);
  if (s.fans) return s.fans;
  const rand = mulberry32((shape.spec.seed ^ 0x51f0a7) >>> 0);
  let rm = 0;
  for (let k = 0; k < shape.rOut.length; k++) rm += shape.rOut[k] / shape.rOut.length;
  const perim = TAU * Math.max(20, rm);
  const n = Math.max(5, Math.min(30, Math.round(perim / 48)));
  const k = Math.min(1.5, shape.height / 150);
  const fans = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    fans[i * 3] = ((i + 0.2 + 0.6 * rand()) / n) * TAU;
    // Toe width 15 to 60 m.
    fans[i * 3 + 1] = (7.5 + 22.5 * rand()) / Math.max(20, rm);
    fans[i * 3 + 2] = (2 + 4.5 * rand() * rand()) * k;
  }
  s.fans = fans;
  return fans;
}

/**
 * Height of the talus apron relief at (phi, t): v2-props M1 6.3, separate debris fans (cones
 * from the wall, widening to the toe) with gullies between them, over a little noise.
 */
function apronBump(shape, phi, t) {
  const n = N2.simplex(Math.cos(phi) * 5 + shape.spec.x * 0.01, Math.sin(phi) * 5 + t * 2.5);
  const k = Math.min(1.5, shape.height / 150);
  const fans = apronFans(shape);
  const prof = (1 - t) * t * 4;
  let fan = 0;
  let cover = 0;
  // Fan k's apex lies in slot k of n equal slots and no fan reaches past its neighbours'
  // slots, so only the five slots around phi can touch it.
  const nF = fans.length / 3;
  const ro = angLerp(shape.rOut, phi);
  let ph = phi % TAU;
  if (ph < 0) ph += TAU;
  const k0 = Math.floor((ph / TAU) * nF);
  for (let q = -2; q <= 2; q++) {
    if (nF < 5 && q !== 0 && Math.abs(q) > (nF - 1) / 2) continue;
    const i = (((k0 + q) % nF) + nF) % nF * 3;
    let d = phi - fans[i];
    d -= TAU * Math.round(d / TAU);
    const hw = fans[i + 1] * (0.4 + 0.6 * t);
    const a = Math.abs(d);
    if (a >= hw) continue;
    const c = 1 - a / hw;
    // Rounded crest, flanks that run out to nothing (v2-rocks R2: a cone's straight flank ended
    // in a fold, and near the wall, where a fan is narrow, in a cliff of sand).
    const sec = c * c * (3 - 2 * c);
    const high = Math.min(fans[i + 2] * Math.pow(1 - t, 0.6) * smoothstep(0, 0.12, t), 0.42 * hw * ro);
    const v = high * sec;
    // Smooth maximum: two fans meet in a swale, not in a crease.
    const kk = Math.min(1.2, 2 * Math.min(fan, v));
    const hh = kk > 1e-6 ? Math.max(kk - Math.abs(fan - v), 0) / kk : 0;
    fan = Math.max(fan, v) + hh * hh * kk * 0.25;
    cover = Math.max(cover, sec);
  }
  // Gullies (0.5 to 2.6 m) where no fan lies, cut along the fall line.
  const gully = (0.5 + (APRON_GULLY_MAX - 0.5) * (0.5 + 0.5 * n)) * k * prof * (1 - smoothstep(0, 0.35, cover));
  return prof * (0.15 + 0.25 * n) * k + fan - gully;
}

/**
 * Talus apron surface height at (phi, r): concave apron from the talus top at the wall to
 * the ground at its outer edge, never below the ground. The apron mesh samples exactly
 * this function at its rows (identical rows at every LOD, coarser LODs drop rows), and the
 * fallen blocks are placed on it.
 * @param {{heightAt: Function}} world
 * @param {FormationShape} shape
 * @param {number} phi
 * @param {number} r
 * @returns {number}
 */
export function skirtSurfaceY(world, shape, phi, r, g0) {
  const { spec } = shape;
  const ri = angLerp(shape.rIn, phi);
  const ro = angLerp(shape.rOut, phi);
  const t = clamp01((r - ri) / Math.max(1, ro - ri));
  // (v2-props review 2: g0, the ground height there if the caller has it)
  const g = g0 ?? world.heightAt(spec.x + Math.cos(phi) * r, spec.z + Math.sin(phi) * r);
  const top = angLerp(shape.gBase, phi) + angLerp(shape.talus, phi);
  if (t >= 1) return g - 1.2;
  return Math.max(skirtY(top, g, t) + apronBump(shape, phi, t), g + 0.15);
}

/**
 * Walkable ground at (x, z): the highest of the heightfield, the rock pavement and the
 * talus apron of any formation shape in range.
 * @param {{heightAt: Function, normalAt: Function}} world
 * @param {Iterable<FormationShape|null>} shapes
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function walkableGroundAt(world, shapes, x, z, mean = false) {
  let g = mean ? pavementMeanAt(x, z) : pavementTopAt(world, x, z);
  for (const shape of shapes) {
    if (!shape) continue;
    const dx = x - shape.spec.x;
    const dz = z - shape.spec.z;
    const d2 = dx * dx + dz * dz;
    // v2-props: squared reject against the largest apron radius before any sqrt or atan2.
    if (d2 >= (/** @type {any} */ (shape).rOutMax2 ?? 1e6)) continue;
    const d = Math.sqrt(d2);
    const phi = Math.atan2(dz, dx);
    if (d >= angLerp(shape.rOut, phi)) continue;
    g = Math.max(g, skirtSurfaceY(world, shape, phi, d));
  }
  return g;
}

/** Talus skirt height: concave apron from the talus top to the ground, never below it. */
function skirtY(top, ground, t) {
  const y = ground + (top - ground) * Math.pow(1 - t, 1.8);
  return Math.max(y, ground + 0.15);
}

/** Archetype heights (unit scale) per type and variant, from a coarse build (shared silhouette). */
const ARCH_H = [];
function archetypeHeight(type, variant) {
  const k = type * 8 + variant;
  if (ARCH_H[k] === undefined) {
    const a = buildRockArchetype(type, variant, 1);
    ARCH_H[k] = a.height;
    a.geometry.dispose();
  }
  return ARCH_H[k];
}

/**
 * Fallen blocks on a talus apron: several hundred size-graded angular blocks and boulders
 * (largest roll furthest, to the toe), resting on the apron surface, sunk 25-40% of their
 * height and tilted to the local slope.
 */
function* placeTalus(world, shape, rand) {
  const { spec } = shape;
  let perim = 0;
  for (let k = 0; k < WRAP_ANGLES; k++) perim += shape.rWall[k] * (TAU / WRAP_ANGLES);
  const nb = Math.round(Math.min(340, Math.max(60, perim / 2.2)));
  const big = Math.min(1.4, spec.height / 140);
  const recs = [];
  // v2-props M1 6.3: three blocks in four lie on a debris fan (graded down the fan).
  const fans = apronFans(shape);
  const nF = fans.length / 3;
  for (let b = 0; b < nb; b++) {
    let ph = rand() * TAU;
    if (rand() < 0.75) {
      const f = Math.floor(rand() * nF) * 3;
      ph = fans[f] + (rand() + rand() - 1) * fans[f + 1] * 0.8;
    }
    const rw = angLerp(shape.rWall, ph);
    const ro = angLerp(shape.rOut, ph);
    const t = Math.pow(rand(), 0.75);
    // Size: power law, larger toward the toe.
    const scale = Math.min(9, (0.35 + 7 * Math.pow(rand(), 3.2) * (0.35 + 0.9 * t)) * big);
    const r = lerp(rw + scale * 0.6, Math.max(rw + scale, ro - scale * 0.3), t);
    const type = rand() < 0.7 ? ROCK_TYPE.BLOCK : ROCK_TYPE.BOULDER;
    const variant = Math.floor(rand() * VARIANTS[type]);
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    const y = skirtSurfaceY(world, shape, ph, r);
    // Local slope of the apron (radial) for the tilt.
    const y2 = skirtSurfaceY(world, shape, ph, r + 1.5);
    const dr = (y2 - y) / 1.5;
    const nx = -dr * c;
    const nzz = -dr * s;
    const nl = Math.hypot(nx, 1, nzz);
    const hgt = archetypeHeight(type, variant) * scale;
    const sink = (0.25 + 0.15 * rand()) * hgt;
    const tx = Math.atan2(nzz / nl, 1 / nl) + (rand() - 0.5) * 0.35;
    const tz = Math.atan2(-nx / nl, 1 / nl) + (rand() - 0.5) * 0.35;
    const priority = scale >= 1.2 ? 0 : rand();
    recs.push(type, variant, spec.x + c * r, y - sink, spec.z + s * r, rand() * TAU, tx, tz, scale, priority, spec.palette, y);
    if (b % 24 === 23) yield;
  }
  return new Float32Array(recs);
}

// ---------------------------------------------------------------------------------------
// Field meshing (surface nets) shared by formations and arches

/**
 * Mesh the zero set of a scalar field (positive inside rock) on a regular grid with surface
 * nets: one vertex per surface cell (mean of the edge crossings), one quad per crossing
 * edge. Smooth normals from the field gradient. Generator; `field(x, y, z, cheap)` may
 * return a bound when `cheap` is set and the point is far from the surface.
 * @param {{x0: number, y0: number, z0: number, nx: number, ny: number, nz: number, c: number}} grid
 * @param {(x: number, y: number, z: number) => number} field
 * @param {(x: number, y: number, z: number) => boolean} [keep] drop quads whose vertices all fail
 * @returns {Generator<void, {position: Float32Array, normal: Float32Array, index: Uint32Array, count: number}>}
 */
export function* surfaceNets(grid, field, keep) {
  const { x0, y0, z0, nx, ny, nz, c } = grid;
  const sx = 1;
  const sy = nx;
  const sz = nx * ny;
  const f = new Float32Array(nx * ny * nz);
  let t0 = performance.now();
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const o = k * sz + j * sy;
      for (let i = 0; i < nx; i++) f[o + i] = field(x0 + i * c, y0 + j * c, z0 + k * c);
      if (performance.now() - t0 > 0.6) {
        yield;
        t0 = performance.now();
      }
    }
  }
  // Vertices: one per cell with a sign change.
  const cellV = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cx = nx - 1;
  const cy = ny - 1;
  let pos = new Float32Array(3 * 4096);
  let nor = new Float32Array(3 * 4096);
  let count = 0;
  const corner = new Float32Array(8);
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const o = k * sz + j * sy + i;
        let mask = 0;
        for (let q = 0; q < 8; q++) {
          const v = f[o + (q & 1) * sx + ((q >> 1) & 1) * sy + ((q >> 2) & 1) * sz];
          corner[q] = v;
          if (v > 0) mask |= 1 << q;
        }
        if (mask === 0 || mask === 255) continue;
        let px = 0;
        let py = 0;
        let pz = 0;
        let ne = 0;
        for (const [a, b] of EDGES) {
          const va = corner[a];
          const vb = corner[b];
          if (va > 0 === vb > 0) continue;
          const t = va / (va - vb);
          px += (a & 1) + (((b & 1) - (a & 1)) * t);
          py += ((a >> 1) & 1) + ((((b >> 1) & 1) - ((a >> 1) & 1)) * t);
          pz += ((a >> 2) & 1) + ((((b >> 2) & 1) - ((a >> 2) & 1)) * t);
          ne++;
        }
        px /= ne;
        py /= ne;
        pz /= ne;
        // Gradient by trilinear differences across the cell.
        const gx = corner[1] - corner[0] + corner[3] - corner[2] + corner[5] - corner[4] + corner[7] - corner[6];
        const gy = corner[2] - corner[0] + corner[3] - corner[1] + corner[6] - corner[4] + corner[7] - corner[5];
        const gz = corner[4] - corner[0] + corner[5] - corner[1] + corner[6] - corner[2] + corner[7] - corner[3];
        const gl = Math.hypot(gx, gy, gz) || 1;
        if (count * 3 + 3 > pos.length) {
          const p2 = new Float32Array(pos.length * 2);
          p2.set(pos);
          pos = p2;
          const n2 = new Float32Array(nor.length * 2);
          n2.set(nor);
          nor = n2;
        }
        pos[count * 3] = x0 + (i + px) * c;
        pos[count * 3 + 1] = y0 + (j + py) * c;
        pos[count * 3 + 2] = z0 + (k + pz) * c;
        nor[count * 3] = -gx / gl;
        nor[count * 3 + 1] = -gy / gl;
        nor[count * 3 + 2] = -gz / gl;
        cellV[(k * cy + j) * cx + i] = count++;
      }
      if (performance.now() - t0 > 0.6) {
        yield;
        t0 = performance.now();
      }
    }
  }
  // Quads: one per grid edge with a sign change (between the four cells around it).
  const kept = keep ? new Uint8Array(count) : null;
  if (keep) for (let v = 0; v < count; v++) kept[v] = keep(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]) ? 1 : 0;
  let idx = new Uint32Array(6 * 4096);
  let q = 0;
  const cell = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= cx || j >= cy || k >= nz - 1 ? -1 : cellV[(k * cy + j) * cx + i]);
  const quad = (a, b, c2, d, flip) => {
    if (a < 0 || b < 0 || c2 < 0 || d < 0) return;
    if (kept && !kept[a] && !kept[b] && !kept[c2] && !kept[d]) return;
    if (q + 6 > idx.length) {
      const i2 = new Uint32Array(idx.length * 2);
      i2.set(idx);
      idx = i2;
    }
    if (flip) {
      idx[q++] = a;
      idx[q++] = c2;
      idx[q++] = b;
      idx[q++] = a;
      idx[q++] = d;
      idx[q++] = c2;
    } else {
      idx[q++] = a;
      idx[q++] = b;
      idx[q++] = c2;
      idx[q++] = a;
      idx[q++] = c2;
      idx[q++] = d;
    }
  };
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const o = k * sz + j * sy + i;
        const inside = f[o] > 0;
        // Edge along +x.
        if (i < nx - 1 && inside !== f[o + sx] > 0) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), !inside);
        // Edge along +y.
        if (j < ny - 1 && inside !== f[o + sy] > 0) quad(cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1), !inside);
        // Edge along +z.
        if (k < nz - 1 && inside !== f[o + sz] > 0) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), !inside);
      }
      if (performance.now() - t0 > 0.6) {
        yield;
        t0 = performance.now();
      }
    }
  }
  return { position: pos.slice(0, count * 3), normal: nor.slice(0, count * 3), index: idx.slice(0, q), count, field: f, grid };
}

/** Trilinear sample of a surface-nets grid field (clamped to the grid). */
function sampleGrid(net, x, y, z) {
  const { x0, y0, z0, nx, ny, nz, c } = net.grid;
  const f = net.field;
  const gx = Math.min(nx - 1.001, Math.max(0, (x - x0) / c));
  const gy = Math.min(ny - 1.001, Math.max(0, (y - y0) / c));
  const gz = Math.min(nz - 1.001, Math.max(0, (z - z0) / c));
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const k = Math.floor(gz);
  const fx = gx - i;
  const fy = gy - j;
  const fz = gz - k;
  const o = (k * ny + j) * nx + i;
  const L = (a, b, t) => a + (b - a) * t;
  const sy = nx;
  const sz = nx * ny;
  return L(
    L(L(f[o], f[o + 1], fx), L(f[o + sy], f[o + sy + 1], fx), fy),
    L(L(f[o + sz], f[o + sz + 1], fx), L(f[o + sz + sy], f[o + sz + sy + 1], fx), fy),
    fz,
  );
}

/**
 * Per-vertex occlusion (field sampled along the normal: nearby rock occludes), curvature
 * (convex > 0) and height above the foot, written as `aRockAO`.
 */
function* fieldVertexAO(net, groundY, sandiness) {
  const { position: p, normal: n, count } = net;
  const c = net.grid.c;
  const ao = new Float32Array(count * 4);
  let t0 = performance.now();
  for (let v = 0; v < count; v++) {
    const x = p[v * 3];
    const y = p[v * 3 + 1];
    const z = p[v * 3 + 2];
    const nx = n[v * 3];
    const ny = n[v * 3 + 1];
    const nz = n[v * 3 + 2];
    let occ = 0;
    for (const d of [1.5, 3, 6]) {
      const dd = Math.max(d, c * 1.2);
      const fs = sampleGrid(net, x + nx * dd, y + ny * dd, z + nz * dd);
      occ += clamp01((fs + dd) / dd) / 3;
    }
    // Down-facing undersides of ledges and alcove roofs.
    occ = clamp01(occ * 1.3 + Math.max(0, -ny) * 0.35);
    const e = c * 1.2;
    const lap = sampleGrid(net, x + e, y, z) + sampleGrid(net, x - e, y, z) + sampleGrid(net, x, y, z + e) + sampleGrid(net, x, y, z - e) - 4 * sampleGrid(net, x, y, z);
    ao[v * 4] = occ;
    ao[v * 4 + 1] = Math.max(-1, Math.min(1, (-lap / e) * 2.5));
    ao[v * 4 + 2] = Math.max(0, y - groundY(x, z)) + 1;
    ao[v * 4 + 3] = sandiness;
    if ((v & 63) === 63 && performance.now() - t0 > 0.6) {
      yield;
      t0 = performance.now();
    }
  }
  return ao;
}

/** Formation LODs: target surface quads (LOD 0) and cell size factors. */
const FIELD_LOD = FORM_LOD; // per quality tier (look-props P1a); Low = { quads0: 10000, minCell: 1.3, maxCell: 5.5, factor: [1, 2, 4] }
/** Talus apron LODs: rows (subsets of the LOD 0 rows) and column divisor. */
const APRON_ROWS = [12, 6, 3];

/** Joint slot carve of one joint family at (x, y, z): signed distance-like value (< 0 inside the slot). */
function jointCarve(shape, J, x, z, hn, rr, R) {
  const u = ((x - shape.spec.x) * J.dx + (z - shape.spec.z) * J.dz + J.o) / J.s;
  const n = Math.round(u);
  const d = Math.abs(u - n) * J.s;
  const h = hash32(J.seed, n, 0, 71) / 4294967296;
  if (h > 0.72) return 1e3;
  const h2 = hash32(J.seed, n, 1, 71) / 4294967296;
  // Chimneys start partway up; slots are wider and deeper near the crown (notches).
  const start = h2 < 0.4 ? 0 : 0.15 + 0.6 * h2;
  if (hn < start) return 1e3;
  // V-shaped in plan: narrow at depth, opening toward the face (arêtes and buttresses between).
  const w = (0.8 + 3.5 * h * h) * (1 + 0.8 * smoothstep(0.8, 1, hn)) * (shape.spec.kind === 'spire' ? 0.6 : 1) + Math.max(0, rr - (R - (4 + 22 * h2))) * 0.35;
  const depth = (4 + 22 * h2) * (1 + 1.5 * smoothstep(0.85, 1, hn));
  return Math.max(d - w * 0.5, R - depth - rr);
}

/**
 * Rock field of a formation (metres, positive inside): angular plan x profile; soft beds
 * recessed behind hard ones (ledges, overhangs, alcoves) with broken ledge edges; vertical
 * fluting; two vertical joint sets cutting slots, chimneys, re-entrant corners and
 * detached pillars; ridged 3D relief; crown with pinnacles; wraps never inside their
 * heightfield butte.
 */
function formationField(shape, noiseBand, world) {
  if (FORM_LOD) return formationFieldLook(shape, noiseBand, { angLerp, enclosureR, profileScale, jointCarve, hash32, levels: ENCL_LEVELS, apronY: world ? (phi, r, g) => skirtSurfaceY(world, shape, phi, r, g) : null }); // look-props P1
  const { spec } = shape;
  const H = shape.height;
  const nzN = createNoise(spec.seed ^ 0x5151);
  const fluteN = Math.max(8, Math.round((TAU * spec.r * Math.sqrt(spec.stretch)) / (spec.kind === 'spire' ? 6 : 10)));
  const fluteA = spec.kind === 'spire' || spec.kind === 'tower' ? 1.2 : 0.9;
  const seedN = spec.seed & 0xffff;
  const topAt = (x, z) => {
    let t = shape.topY + 1.5 * nzN.simplex(x / 40, z / 40);
    for (const [px, pz, pr, ph] of shape.pins) {
      const d = Math.hypot(x - px, z - pz);
      t = Math.max(t, shape.topY + ph * smoothstep(pr, pr * 0.55, d) * (1 - 0.2 * smoothstep(0, pr, d)));
    }
    return t;
  };
  return (x, y, z, rMaxY) => {
    const dx = x - spec.x;
    const dz = z - spec.z;
    const rr = Math.hypot(dx, dz);
    const top = topAt(x, z);
    const bot = shape.baseY - 6;
    if (y > top + 3 || y < bot - 3) return Math.min(top - y, y - bot);
    // Cheap bounds far from the walls.
    if (rr > rMaxY) return Math.min(rMaxY - rr, top - y, y - bot);
    const phi = Math.atan2(dz, dx);
    const hn = clamp01((y - shape.baseY) / H);
    let R = angLerp(shape.plan, phi) * profileScale(spec.kind, hn);
    // Deep inside: no joint, bed recess or relief reaches here.
    if (R - rr > shape.erosion * 1.5 + 2.5 + 26 * (1 + 1.5 * smoothstep(0.85, 1, hn)) && top - y > 3 && y - bot > 3) return 3;
    // Beds: soft beds recede behind hard ones; ledge edges broken by noise.
    const brk = 0.55 + 0.9 * (0.5 + 0.5 * nzN.simplex(phi * 3.1 + y / 23, y / 7));
    R -= shape.erosion * (1 - ledgeHardness(spec.palette, x, y, z)) * brk;
    // Vertical fluting.
    const tf = (phi / TAU) * fluteN + 0.15 * nzN.simplex(y / 30, phi * 2);
    R -= fluteA * Math.pow(Math.abs(Math.sin(Math.PI * tf)), 0.6) * smoothstep(0.05, 0.2, hn);
    let f = R - rr;
    for (const J of shape.joints) f = Math.min(f, jointCarve(shape, J, x, z, hn, rr, R));
    f = Math.min(f, top - y, y - bot);
    // Ridged relief (0.2..1.5 m), only where it can move the surface.
    if (Math.abs(f) < noiseBand) {
      const n1 = vnoise3(x / 7.5, y / 5.5, z / 7.5, seedN);
      const n2 = vnoise3(x / 2.7, y / 2.2, z / 2.7, seedN + 7);
      f += 1.1 * (0.35 - Math.abs(n1)) + 0.35 * n2;
    }
    return Math.max(f, enclosureR(shape, phi, y) - rr);
  };
}

/**
 * Build formation geometry at a LOD (generator): the formation field meshed with surface
 * nets (every LOD from the same field, so silhouettes agree) plus the talus apron, merged
 * into one geometry. Bakes occlusion, curvature and height above the foot into `aRockAO`;
 * apron vertices carry `aRock.w = -1` (rubble shading, no strata bands).
 * @param {{heightAt: Function}} world
 * @param {FormationShape} shape
 * @param {number} lod 0..2
 * @returns {Generator<void, THREE.BufferGeometry>}
 */
export function* buildFormationGeometry(world, shape, lod) {
  const { spec } = shape;
  const H = shape.height;
  // Cell size from the surface area so LOD 0 stays within its triangle budget.
  let rMax = 0;
  let perim = 0;
  let area = 0;
  for (let k = 0; k < TIER_RES; k++) {
    rMax = Math.max(rMax, shape.plan[k]);
    perim += shape.plan[k] * (TAU / TIER_RES);
    area += 0.5 * shape.plan[k] ** 2 * (TAU / TIER_RES);
  }
  if (shape.encl) for (let k = 0; k < WRAP_ANGLES; k++) rMax = Math.max(rMax, shape.encl[1][k] * 1.03 + 2.5);
  const surf = perim * H + area * (spec.kind === 'spire' ? 0.2 : 1);
  const c0 = Math.min(FIELD_LOD.maxCell, Math.max(FIELD_LOD.minCell, Math.sqrt(surf / FIELD_LOD.quads0)));
  const c = c0 * FIELD_LOD.factor[lod];
  const pinMax = Math.max(shape.pins.reduce((m, p) => Math.max(m, p[3]), 0), formationTopExtra(shape, { angLerp, enclosureR, profileScale }));
  const y0 = shape.baseY - 8;
  const y1 = shape.topY + pinMax + 4;
  const ext = rMax + 6 + 2 * c;
  const grid = { x0: spec.x - ext, y0, z0: spec.z - ext, nx: Math.ceil((2 * ext) / c) + 1, ny: Math.ceil((y1 - y0) / c) + 1, nz: Math.ceil((2 * ext) / c) + 1, c };
  // Per-height radial bounds for the cheap path (margin covers relief, flutes and cells).
  const fieldFn = formationField(shape, 1.3 + 2 * c, world);
  fieldFn.setGrid?.(grid); // look-props: per-column cache
  const band = 2.5 * c + 2.5;
  const bounds = new Float32Array(grid.ny);
  for (let j = 0; j < grid.ny; j++) {
    const y = y0 + j * c;
    const hn = clamp01((y - shape.baseY) / H);
    let hi = 0;
    for (let k = 0; k < TIER_RES; k += 2) hi = Math.max(hi, shape.plan[k] * profileScale(spec.kind, hn), enclosureR(shape, (k / TIER_RES) * TAU, y));
    bounds[j] = hi + band;
  }
  const field = (x, y, z) => fieldFn(x, y, z, bounds[Math.min(grid.ny - 1, Math.max(0, Math.round((y - y0) / c)))]);
  // Faces buried under the ground or the apron are dropped.
  const keep = (x, y, z) => {
    const dx = x - spec.x;
    const dz = z - spec.z;
    const phi = Math.atan2(dz, dx);
    const g = angLerp(shape.gBase, phi);
    const ri = angLerp(shape.rIn, phi);
    const ro = angLerp(shape.rOut, phi);
    const t = clamp01((Math.hypot(dx, dz) - ri) / Math.max(1, ro - ri));
    // Below the apron (estimated without the terrain) or the ground: hidden. (v2-props: less
    // the deepest gully between the debris fans, so a gully never opens a hole in the wall.)
    return y > g + angLerp(shape.talus, phi) * Math.pow(1 - t, 1.8) - 2 - c - APRON_GULLY_MAX * Math.min(1.5, H / 150);
  };
  // v2-props review 2: crease normals (a face over 35 degrees from its corner, a fold of about 60+).
  const net0 = cleanFormationNet(yield* surfaceNets(grid, field, keep), 40, (x, y, z) => !keep(x, y - 4 - 3 * c, z));
  yield;
  const net = yield* splitCreasesSliced(net0, 35);
  yield;
  const groundY = (x, z) => angLerp(shape.gBase, Math.atan2(z - spec.z, x - spec.x));
  const aoF = formationVertexLook(shape, net, yield* fieldVertexAO(net, groundY, 1), { world, skirtSurfaceY, angLerp }); // look-props
  yield;
  // Talus apron: polar rows sampling skirtSurfaceY (LOD rows are subsets of LOD 0 rows).
  const S = APRON_ROWS[lod];
  const C = Math.round(Math.min(360, Math.max(96, perim / 2.5)) / FIELD_LOD.factor[lod]);
  const nA = (S + 1) * C;
  const aPos = new Float32Array(nA * 3);
  const aAO = new Float32Array(nA * 4);
  for (let j = 0; j <= S; j++) {
    const t = j / S;
    for (let k = 0; k < C; k++) {
      const ph = (k / C) * TAU;
      const r = lerp(angLerp(shape.rIn, ph), angLerp(shape.rOut, ph), t);
      const x = spec.x + Math.cos(ph) * r;
      const z = spec.z + Math.sin(ph) * r;
      const y = skirtSurfaceY(world, shape, ph, r);
      const o = j * C + k;
      aPos[o * 3] = x;
      aPos[o * 3 + 1] = y;
      aPos[o * 3 + 2] = z;
      aAO[o * 4] = 0.35 * (1 - t) * (1 - t);
      aAO[o * 4 + 2] = Math.max(0, y - world.heightAt(x, z)) + 1;
      aAO[o * 4 + 3] = 0.85; // v2-props review 2: sandiness (1.4 buried the clasts)
    }
    yield;
  }
  const aIdx = new Uint32Array(S * C * 6);
  let q = 0;
  for (let j = 0; j < S; j++) {
    for (let k = 0; k < C; k++) {
      const a = j * C + k;
      const b = j * C + ((k + 1) % C);
      const d = (j + 1) * C + k;
      const e = (j + 1) * C + ((k + 1) % C);
      aIdx[q++] = a;
      aIdx[q++] = b;
      aIdx[q++] = d;
      aIdx[q++] = b;
      aIdx[q++] = e;
      aIdx[q++] = d;
    }
  }
  const aGeo = new THREE.BufferGeometry();
  aGeo.setAttribute('position', new THREE.BufferAttribute(aPos, 3));
  aGeo.setIndex(new THREE.BufferAttribute(aIdx, 1));
  aGeo.computeVertexNormals();
  // Normals up-ish (the apron winds counter-clockwise seen from above).
  const aNor = /** @type {Float32Array} */ (aGeo.attributes.normal.array);
  if (aNor[(C * 1 + 1) * 3 + 1] < 0) {
    for (let t = 0; t < aIdx.length; t += 3) {
      const tmp = aIdx[t + 1];
      aIdx[t + 1] = aIdx[t + 2];
      aIdx[t + 2] = tmp;
    }
    for (let i = 0; i < aNor.length; i++) aNor[i] = -aNor[i];
  }
  // Merge the wall field mesh and the apron.
  const nv = net.count + nA;
  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const ao = new Float32Array(nv * 4);
  const rk = new Float32Array(nv * 4);
  pos.set(net.position, 0);
  pos.set(aPos, net.count * 3);
  nor.set(net.normal, 0);
  nor.set(aNor, net.count * 3);
  ao.set(aoF, 0);
  ao.set(aAO, net.count * 4);
  for (let v = 0; v < nv; v++) {
    rk[v * 4] = spec.palette;
    rk[v * 4 + 1] = shape.baseY;
    rk[v * 4 + 2] = H;
    rk[v * 4 + 3] = v < net.count ? 0 : -1;
  }
  const idx = new Uint32Array(net.index.length + aIdx.length);
  idx.set(net.index, 0);
  for (let i = 0; i < aIdx.length; i++) idx[net.index.length + i] = aIdx[i] + net.count;
  aGeo.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
  geo.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
  geo.computeBoundingSphere();
  return geo;
}

/** Strata LUT resolution, metres (STRATA_PERIOD / STRATA_SIZE). */
const STRATA_RES = 0.25;

/**
 * Natural arch geometry parameters (pure): a 4-7 m thick fin wall along the span with an
 * eroded elliptical window, legs flaring into buttresses, attached to a longer parent fin
 * on one side.
 * @param {FormationSpec} spec
 */
export function archParams(spec) {
  const rand = mulberry32(spec.seed ^ 0xa4c4);
  const W = spec.r * 2;
  const thick = 4 + 3 * rand();
  const leg = 7 + 5 * rand();
  const parent = 18 + 30 * rand();
  const side = rand() < 0.5 ? -1 : 1;
  const crown = 3 + 2 * rand();
  return { W, thick, leg, parent, side, crown, a: W * 0.5, b: spec.height - crown, cy: Math.cos(spec.yaw), sy: Math.sin(spec.yaw) };
}

/**
 * Arch field (positive inside): fin slab minus the window, crown 3-5 m, legs flaring.
 */
function archField(spec, baseY, P) {
  const nzN = createNoise(spec.seed);
  const seedN = spec.seed & 0xffff;
  const Hh = spec.height;
  const half = P.a + P.leg;
  return (x, y, z) => {
    const dx = x - spec.x;
    const dz = z - spec.z;
    const u = dx * P.cy + dz * P.sy;
    const v = -dx * P.sy + dz * P.cy;
    const yr = y - baseY;
    const hn = clamp01(yr / (Hh + 10));
    // Parent fin continues on one side, higher and longer.
    const uEnd = P.side > 0 ? half + P.parent : half;
    const uBeg = P.side < 0 ? -half - P.parent : -half;
    const along = Math.min(u - uBeg, uEnd - u);
    // Top of the wall: crown over the window, parent fin a little higher, rounded ends.
    const pr = P.side * u > half ? smoothstep(half, half + 10, P.side * u) : 0;
    const top = Hh + 2 * nzN.simplex(u / 18, 3.1) + pr * (8 + 6 * nzN.simplex(u / 25, 7.7)) - 12 * (1 - smoothstep(0, 14, along));
    const flare = 1 + 1.1 * Math.pow(1 - clamp01(yr / (Hh * 0.7)), 3);
    let th = P.thick * 0.5 * flare;
    th -= 0.9 * (1 - ledgeHardness(spec.palette, x, y, z)) * (0.6 + 0.8 * (0.5 + 0.5 * nzN.simplex(u / 9, yr / 6)));
    let f = Math.min(th - Math.abs(v), along, top - yr, yr + 8);
    // The window: an ellipse through the fin, its floor below ground.
    const e = Math.hypot(u / P.a, yr / P.b);
    f = Math.min(f, (e - 1) * Math.min(P.a, P.b) * 0.8 + 0.6 * nzN.simplex(u / 6, yr / 6));
    const n1 = vnoise3(x / 6, y / 5, z / 6, seedN);
    f += 0.7 * (0.35 - Math.abs(n1)) + 0.25 * vnoise3(x / 2.4, y / 2, z / 2.4, seedN + 3);
    return f;
  };
}

/**
 * Build a natural arch (generator): a fin wall with an eroded window, meshed with surface
 * nets like the formations; strata ledges follow world height; legs buried 8 m.
 * @param {{heightAt: Function}} world
 * @param {FormationSpec} spec
 * @param {number} lod 0..2
 * @returns {Generator<void, {geometry: THREE.BufferGeometry, baseY: number}>}
 */
export function* buildArchGeometry(world, spec, lod) {
  const P = archParams(spec);
  const half = P.a + P.leg;
  const gA = world.heightAt(spec.x - P.cy * half, spec.z - P.sy * half);
  const gB = world.heightAt(spec.x + P.cy * half, spec.z + P.sy * half);
  const baseY = Math.min(gA, gB, world.heightAt(spec.x, spec.z)) - 1;
  const c = [1.1, 2.2, 4.4][lod];
  const ext = half + P.parent + 8;
  const y0 = baseY - 10;
  const grid = { x0: spec.x - ext, y0, z0: spec.z - ext, nx: Math.ceil((2 * ext) / c) + 1, ny: Math.ceil((spec.height + 40) / c) + 1, nz: Math.ceil((2 * ext) / c) + 1, c };
  const fieldFn = archField(spec, baseY, P);
  const thMax = P.thick * 1.6 + 4;
  const field = (x, y, z) => {
    const v = -(x - spec.x) * P.sy + (z - spec.z) * P.cy;
    if (Math.abs(v) > thMax + 2 * c) return thMax - Math.abs(v);
    return fieldFn(x, y, z);
  };
  const keep = (x, y, z) => y > world.heightAt(x, z) - 2 - c;
  const net = yield* surfaceNets(grid, field, keep);
  const ao = yield* fieldVertexAO(net, (x, z) => world.heightAt(x, z), 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(net.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(net.normal, 3));
  geo.setIndex(new THREE.BufferAttribute(net.index, 1));
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
  geo.setAttribute('aRock', constantRockAttr(net.count, spec.palette, baseY, spec.height, 0));
  geo.computeBoundingSphere();
  return { geometry: geo, baseY };
}

/**
 * Collider circles of an arch along its legs and parent fin (where the wall stands at
 * walking height): `[x, z, r]` triples.
 * @param {{heightAt: Function}} world
 * @param {FormationSpec} spec
 * @returns {number[]}
 */
export function archColliders(world, spec) {
  const P = archParams(spec);
  const half = P.a + P.leg;
  const out = [];
  const uBeg = P.side < 0 ? -half - P.parent : -half;
  const uEnd = P.side > 0 ? half + P.parent : half;
  const r = P.thick * 0.5 * 2.1;
  for (let u = uBeg + r * 0.5; u <= uEnd - r * 0.5; u += r * 0.8) {
    // Inside the window at walking height there is no rock.
    if (Math.abs(u) < P.a * Math.sqrt(1 - (2 / P.b) ** 2) - r * 0.6) continue;
    out.push(spec.x + P.cy * u, spec.z + P.sy * u, r);
  }
  return out;
}

function constantRockAttr(count, palette, baseY, height, ledge) {
  const a = new Float32Array(count * 4);
  for (let k = 0; k < count; k++) {
    a[k * 4] = palette;
    a[k * 4 + 1] = baseY;
    a[k * 4 + 2] = height;
    a[k * 4 + 3] = ledge;
  }
  return new THREE.BufferAttribute(a, 4);
}

// ---------------------------------------------------------------------------------------
// First Camp dressing (authored, fixed offsets from the camp origin)

const CLOTH_VERT_PARS = /* glsl */ `
uniform float uClothTime;
uniform float uClothWind;
attribute float aFlap;
varying vec2 vClothUv;
`;
const CLOTH_VERT = /* glsl */ `
float clWave = sin( uClothTime * 2.6 + position.x * 2.1 + position.z * 1.3 ) * 0.6 + sin( uClothTime * 4.3 + position.x * 3.7 ) * 0.4;
transformed.y += aFlap * clWave * ( 0.02 + 0.05 * uClothWind );
vClothUv = uv;
`;
const CLOTH_FRAG_PARS = /* glsl */ `
uniform vec3 uClothSun;
uniform vec3 uClothSunColor;
varying vec2 vClothUv;
float clHash( vec2 p ) { return fract( sin( dot( p, vec2( 41.3, 289.1 ) ) ) * 15731.7 ); }
`;
// Plain weave in metres: warp and weft threads ~4 mm, slub, faded before it aliases.
const CLOTH_FRAG_MAP = /* glsl */ `
#include <map_fragment>
vec2 clT = vClothUv * 240.0;
float clFw = clamp( 1.0 - max( fwidth( clT.x ), fwidth( clT.y ) ) * 0.7, 0.0, 1.0 );
float clWx = sin( clT.x * 6.2832 );
float clWy = sin( clT.y * 6.2832 );
float clCheck = step( 0.0, sin( floor( clT.x ) * 3.1416 + floor( clT.y ) * 3.1416 + 1.57 ) );
float clSlub = clHash( floor( vec2( clT.x * 0.08, clT.y ) ) ) * 0.5 + clHash( floor( vec2( clT.x, clT.y * 0.08 ) ) ) * 0.5;
diffuseColor.rgb *= 1.0 + clFw * ( 0.06 * ( clCheck - 0.5 ) + 0.1 * ( clSlub - 0.5 ) );
// Dust and sun-fade toward the hem.
float clEdge = min( min( vClothUv.x, vClothUv.y ), min( 2.9 - vClothUv.x, 2.3 - vClothUv.y ) );
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.86, 0.78, 0.66 ), smoothstep( 0.35, 0.0, clEdge ) * 0.6 );
`;
const CLOTH_FRAG_NORMAL = /* glsl */ `
#include <normal_fragment_maps>
normal = normalize( normal + clFw * 0.12 * ( vec3( clWx, 0.0, 0.0 ) * ( 1.0 - clCheck ) + vec3( 0.0, clWy, 0.0 ) * clCheck ) );
`;
// Sun through the cloth: the shaded side glows warm (thin woven fabric).
const CLOTH_FRAG_EMISSIVE = /* glsl */ `
#include <emissivemap_fragment>
vec3 clNw = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
float clBack = max( 0.0, -dot( clNw, uClothSun ) );
totalEmissiveRadiance += diffuseColor.rgb * uClothSunColor * clBack * 0.22;
`;

function jarGeometry(h, r, seed) {
  const pts = [
    [0.0, 0],
    [0.55, 0.02],
    [0.85, 0.15],
    [1.0, 0.42],
    [0.92, 0.68],
    [0.55, 0.86],
    [0.42, 0.93],
    [0.5, 1.0],
    [0.44, 1.0],
  ].map(([a, b]) => new THREE.Vector2(a * r, b * h));
  const g = new THREE.LatheGeometry(pts, 28);
  // Clay: hand-formed wobble, darker fire-blushed base and a darker worn rim.
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const rand = mulberry32(seed);
  const ph = rand() * TAU;
  const base = new THREE.Color(0x9a5a3a);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const k = 1 + 0.025 * Math.sin(a * 3 + ph) + 0.015 * Math.sin(y * 40 + a * 2);
    p.setXYZ(i, x * k, y, z * k);
    const hn = y / h;
    const n = 0.9 + 0.2 * (0.5 + 0.5 * Math.sin(a * 7 + y * 31 + ph) * Math.sin(a * 3 - y * 17));
    const dark = 1 - 0.35 * smoothstep(0.25, 0, hn) - 0.25 * smoothstep(0.9, 1, hn);
    const c = base.clone().multiplyScalar(n * dark);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Rolled blanket: a spiral sheet (visible spiral end caps), woven bands, two cord ties. */
function blanketGeometry() {
  const L = 0.95;
  const turns = 3.2;
  const segA = 96;
  const segL = 16;
  const r0 = 0.035;
  const r1 = 0.17;
  const th = 0.014;
  const pos = [];
  const col = [];
  const idx = [];
  const cream = new THREE.Color(0xcfc2a6);
  const brown = new THREE.Color(0x8a6a44);
  const red = new THREE.Color(0x7c2a24);
  const colorAt = (u) => {
    // Crimson border near each end, thin brown stripes on a cream body.
    const e = Math.min(u, 1 - u) * L;
    if (e < 0.06) return red;
    if (e < 0.075) return cream;
    if (e < 0.095) return brown;
    return Math.sin(u * L * 50) > 0.92 ? brown : cream;
  };
  const ring = [];
  for (let i = 0; i <= segA; i++) {
    const t = i / segA;
    const a = t * turns * TAU;
    const r = r0 + (r1 - r0) * t;
    ring.push([Math.cos(a), Math.sin(a), r]);
  }
  // Outer and inner surface of the sheet, each a (segA+1) x (segL+1) grid along the roll (x).
  for (const side of [0, 1]) {
    for (let j = 0; j <= segL; j++) {
      const u = j / segL;
      const x = (u - 0.5) * L;
      const c = colorAt(u);
      for (let i = 0; i <= segA; i++) {
        const [ca, sa, r] = ring[i];
        const rr = r + (side ? -th : 0);
        pos.push(x, ca * rr, sa * rr);
        const k = side ? 0.8 : 1;
        col.push(c.r * k, c.g * k, c.b * k);
      }
    }
  }
  const S = (segA + 1) * (segL + 1);
  for (let j = 0; j < segL; j++) {
    for (let i = 0; i < segA; i++) {
      const a = j * (segA + 1) + i;
      const b = a + 1;
      const c = a + segA + 1;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
      idx.push(S + a, S + b, S + c, S + b, S + d, S + c);
    }
  }
  // End caps: the spiral edge of the sheet (outer to inner surface).
  for (const j of [0, segL]) {
    for (let i = 0; i < segA; i++) {
      const a = j * (segA + 1) + i;
      const b = a + 1;
      if (j === 0) idx.push(a, b, S + a, b, S + b, S + a);
      else idx.push(a, S + a, b, b, S + a, S + b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const ties = [];
  for (const x of [-0.27, 0.27]) {
    const t = new THREE.TorusGeometry(r1 + 0.006, 0.007, 6, 40).rotateY(Math.PI / 2).translate(x, 0, 0);
    const n = t.attributes.position.count;
    const tc = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) tc.set([0.33, 0.25, 0.17], i * 3);
    t.setAttribute('color', new THREE.BufferAttribute(tc, 3));
    t.deleteAttribute('uv');
    ties.push(t);
  }
  return mergeGeometries([g, ...ties]);
}

/** A sagging rope between two points (thin tube). */
function ropeGeometry(a, b, sag) {
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    pts.push(new THREE.Vector3(lerp(a[0], b[0], t), lerp(a[1], b[1], t) - sag * 4 * t * (1 - t), lerp(a[2], b[2], t)));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.005, 5, false);
}

/** Irregular soft-edged ash bed with charcoal specks (RGBA texture). */
function ashTexture() {
  const n = 128;
  const data = new Uint8Array(n * n * 4);
  const nz = createNoise(0xa5);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n - 0.5;
      const v = (j + 0.5) / n - 0.5;
      const a = Math.atan2(v, u);
      const d = Math.hypot(u, v) * 2;
      const edge = 0.72 + 0.12 * nz.simplex(Math.cos(a) * 2, Math.sin(a) * 2) + 0.05 * nz.simplex(u * 14, v * 14);
      const alpha = 1 - smoothstep(edge - 0.25, edge, d);
      const g = 0.5 + 0.5 * nz.simplex(u * 9 + 3, v * 9);
      const speck = nz.simplex(u * 40, v * 40) > 0.55 ? 0.35 : 1;
      const burnt = 1 - 0.55 * smoothstep(0.5, 0, d);
      const c = (0.34 + 0.14 * g) * speck * burnt;
      const o = (j * n + i) * 4;
      data[o] = Math.round(255 * c);
      data[o + 1] = Math.round(255 * c * 0.93);
      data[o + 2] = Math.round(255 * c * 0.86);
      data[o + 3] = Math.round(255 * alpha);
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * Build the First Camp dressing, standing on the rock pavement: a woven shade cloth tied
 * between two poles and two stakes (catenary sag, folded hem, guy ropes), a fire ring of
 * nine stones on an irregular ash bed with charcoal, two clay jars (one tipped over) and a
 * rolled blanket with cord ties. One mesh per material; contact blobs under every prop.
 * @param {object} world
 * @param {THREE.Material} rockMat
 * @param {RockArchetype} stoneArch
 * @returns {{ group: THREE.Group, cloth: {uniforms: object}, blobs: THREE.Matrix4[], dispose: () => void }}
 */
function buildCampDressing(world, rockMat, stoneArch) {
  const group = new THREE.Group();
  group.name = 'first-camp';
  const disposables = [];
  const ground = (x, z) => pavementTopAt(world, FIRST_CAMP.x + x, FIRST_CAMP.z + z);
  const W = (x, y, z) => [FIRST_CAMP.x + x, y, FIRST_CAMP.z + z];
  const blobs = [];
  const blob = (x, z, r) => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(FIRST_CAMP.x + x, ground(x, z) + 0.03, FIRST_CAMP.z + z), new THREE.Quaternion(), new THREE.Vector3(2 * r, 1, 2 * r));
    blobs.push(m);
  };
  const mesh = (geo, mat, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = true;
    group.add(m);
    disposables.push(geo);
    return m;
  };
  const rand = mulberry32(0xf12e);

  // Fire ring.
  const fx = -3.2;
  const fz = -5.4;
  const gF = ground(fx, fz);
  const stones = new THREE.InstancedMesh(stoneArch.geometry.clone(), rockMat, 9);
  disposables.push(stones.geometry);
  const rockA = new Float32Array(9 * 4);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU + rand() * 0.2;
    const sx = fx + Math.cos(a) * 0.62;
    const sz = fz + Math.sin(a) * 0.62;
    const s = 0.24 + 0.1 * rand();
    q.setFromEuler(e.set((rand() - 0.5) * 0.4, rand() * TAU, (rand() - 0.5) * 0.4));
    const g = ground(sx, sz);
    m4.compose(new THREE.Vector3(FIRST_CAMP.x + sx, g - 0.04, FIRST_CAMP.z + sz), q, new THREE.Vector3(s, s, s));
    stones.setMatrixAt(i, m4);
    rockA.set([PALETTE.camp, g, s * stoneArch.height, 0], i * 4);
  }
  stones.geometry.setAttribute('aRock', new THREE.InstancedBufferAttribute(rockA, 4));
  stones.castShadow = true;
  stones.receiveShadow = true;
  useRockShadows(stones, rockMat);
  group.add(stones);
  blob(fx, fz, 1.05);
  const ashTex = ashTexture();
  const ashMat = new THREE.MeshStandardMaterial({ map: ashTex, roughness: 1, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const ashGeo = new THREE.PlaneGeometry(1.25, 1.25).rotateX(-Math.PI / 2).translate(...W(fx, gF + 0.025, fz));
  mesh(ashGeo, ashMat, false);

  // Wood: poles, stakes and charcoal (one mesh).
  const woodParts = [];
  for (let i = 0; i < 5; i++) {
    const c = new THREE.CylinderGeometry(0.025 + 0.015 * rand(), 0.035, 0.35 + 0.25 * rand(), 6);
    c.rotateX(Math.PI / 2 - 0.15).rotateY(rand() * TAU).translate(...W(fx + (rand() - 0.5) * 0.35, gF + 0.06, fz + (rand() - 0.5) * 0.35));
    woodParts.push(c);
  }
  // Shade cloth: front edge on two poles, back edge tied to two stakes.
  const p1 = [1.4, -8.6, 2.05];
  const p2 = [4.3, -7.2, 1.85];
  const lx = p2[0] - p1[0];
  const lz = p2[1] - p1[1];
  const ll = Math.hypot(lx, lz);
  const bx = (lz / ll) * -2.3;
  const bz = (-lx / ll) * -2.3;
  const tie = [
    [p1[0], ground(p1[0], p1[1]) + p1[2], p1[1]],
    [p2[0], ground(p2[0], p2[1]) + p2[2], p2[1]],
    [p2[0] + bx, ground(p2[0] + bx, p2[1] + bz) + 0.35, p2[1] + bz],
    [p1[0] + bx, ground(p1[0] + bx, p1[1] + bz) + 0.35, p1[1] + bz],
  ];
  for (const [x, z, h] of [p1, p2]) {
    const g = ground(x, z);
    const pole = new THREE.CylinderGeometry(0.028, 0.038, h + 0.18, 8).translate(0, (h + 0.18) / 2 - 0.08, 0).rotateZ(0.035).translate(...W(x, g, z));
    woodParts.push(pole);
    blob(x, z, 0.18);
  }
  // Stakes in front of the poles (guy ropes) and behind (cloth ties).
  const out = [-lz / ll, lx / ll];
  const stakes = [
    [p1[0] - (lx / ll) * 0.9 - out[0] * 0.2, p1[1] - (lz / ll) * 0.9 - out[1] * 0.2],
    [p2[0] + (lx / ll) * 0.9 - out[0] * 0.2, p2[1] + (lz / ll) * 0.9 - out[1] * 0.2],
    [tie[2][0] + bx * 0.25, tie[2][2] + bz * 0.25],
    [tie[3][0] + bx * 0.25, tie[3][2] + bz * 0.25],
  ];
  for (const [x, z] of stakes) {
    const st = new THREE.CylinderGeometry(0.018, 0.012, 0.32, 5).rotateZ(0.3).translate(...W(x, ground(x, z) + 0.12, z));
    woodParts.push(st);
  }
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6e5a44, roughness: 0.85 });
  mesh(mergeGeometries(woodParts.map((g) => (g.index ? g.toNonIndexed() : g)).map((g) => {
    g.deleteAttribute('uv');
    return g;
  })), woodMat);
  for (const g of woodParts) g.dispose();
  // Guy ropes from the pole tops to the front stakes, ties from the back corners to the rear stakes.
  const ropeParts = [];
  const tieW = (t) => [FIRST_CAMP.x + t[0], t[1], FIRST_CAMP.z + t[2]];
  const stakeW = ([x, z]) => W(x, ground(x, z) + 0.2, z);
  ropeParts.push(ropeGeometry(tieW(tie[0]), stakeW(stakes[0]), 0.05));
  ropeParts.push(ropeGeometry(tieW(tie[1]), stakeW(stakes[1]), 0.05));
  ropeParts.push(ropeGeometry(tieW(tie[2]), stakeW(stakes[2]), 0.02));
  ropeParts.push(ropeGeometry(tieW(tie[3]), stakeW(stakes[3]), 0.02));
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x8c7556, roughness: 0.95 });
  mesh(mergeGeometries(ropeParts), ropeMat, false);
  for (const g of ropeParts) g.dispose();
  // The cloth: catenary sag between the four tie points, a folded hem (thickness), flapping edges.
  const NU = 22;
  const NV = 16;
  const cw = ll;
  const cd = 2.3;
  const clothPos = [];
  const clothUv = [];
  const flap = [];
  const corner = (u, v) => {
    const top = [lerp(tie[0][0], tie[1][0], u), lerp(tie[0][1], tie[1][1], u), lerp(tie[0][2], tie[1][2], u)];
    const bot = [lerp(tie[3][0], tie[2][0], u), lerp(tie[3][1], tie[2][1], u), lerp(tie[3][2], tie[2][2], u)];
    const sag = 0.16 * Math.sin(Math.PI * u) + 0.12 * Math.sin(Math.PI * v) + 0.1 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
    return [FIRST_CAMP.x + lerp(bot[0], top[0], v), lerp(bot[1], top[1], v) - sag, FIRST_CAMP.z + lerp(bot[2], top[2], v)];
  };
  for (let j = 0; j <= NV; j++) {
    for (let i = 0; i <= NU; i++) {
      const u = i / NU;
      const v = j / NV;
      clothPos.push(...corner(u, v));
      clothUv.push(u * cw, v * cd);
      flap.push(Math.sin(Math.PI * u) * (0.3 + 0.7 * Math.max(Math.sin(Math.PI * v), v > 0.85 ? 1 : 0)) * Math.min(1, Math.min(u, 1 - u) * 6));
    }
  }
  const clothIdx = [];
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      const a = j * (NU + 1) + i;
      clothIdx.push(a, a + 1, a + NU + 1, a + 1, a + NU + 2, a + NU + 1);
    }
  }
  // Hem: a folded strip under the edge, 3 cm wide, 1 cm below.
  const base = clothPos.length / 3;
  const edgeLoop = [];
  for (let i = 0; i <= NU; i++) edgeLoop.push(i);
  for (let j = 1; j <= NV; j++) edgeLoop.push(j * (NU + 1) + NU);
  for (let i = NU - 1; i >= 0; i--) edgeLoop.push(NV * (NU + 1) + i);
  for (let j = NV - 1; j >= 1; j--) edgeLoop.push(j * (NU + 1));
  const cxm = tie.reduce((s, t) => s + t[0], 0) / 4 + FIRST_CAMP.x;
  const czm = tie.reduce((s, t) => s + t[2], 0) / 4 + FIRST_CAMP.z;
  for (const k of edgeLoop) {
    const x = clothPos[k * 3];
    const y = clothPos[k * 3 + 1];
    const z = clothPos[k * 3 + 2];
    const dx = cxm - x;
    const dz = czm - z;
    const dl = Math.hypot(dx, dz) || 1;
    clothPos.push(x + (dx / dl) * 0.035, y - 0.012, z + (dz / dl) * 0.035);
    clothUv.push(clothUv[k * 2], clothUv[k * 2 + 1]);
    flap.push(flap[k]);
  }
  for (let n = 0; n < edgeLoop.length; n++) {
    const a = edgeLoop[n];
    const b = edgeLoop[(n + 1) % edgeLoop.length];
    const a2 = base + n;
    const b2 = base + ((n + 1) % edgeLoop.length);
    clothIdx.push(a, a2, b, b, a2, b2);
  }
  const clothGeo = new THREE.BufferGeometry();
  clothGeo.setAttribute('position', new THREE.Float32BufferAttribute(clothPos, 3));
  clothGeo.setAttribute('uv', new THREE.Float32BufferAttribute(clothUv, 2));
  clothGeo.setAttribute('aFlap', new THREE.Float32BufferAttribute(flap, 1));
  clothGeo.setIndex(clothIdx);
  clothGeo.computeVertexNormals();
  const clothUniforms = { uClothTime: { value: 0 }, uClothWind: { value: 0.4 }, uClothSun: { value: new THREE.Vector3(0, 1, 0) }, uClothSunColor: { value: new THREE.Color(1, 0.9, 0.75) } };
  const clothMat = new THREE.MeshStandardMaterial({ color: 0xd3c4a2, roughness: 0.93, side: THREE.DoubleSide });
  clothMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, clothUniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${CLOTH_VERT_PARS}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${CLOTH_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CLOTH_FRAG_PARS}`)
      .replace('#include <map_fragment>', CLOTH_FRAG_MAP)
      .replace('#include <normal_fragment_maps>', CLOTH_FRAG_NORMAL)
      .replace('#include <emissivemap_fragment>', CLOTH_FRAG_EMISSIVE);
  };
  clothMat.customProgramCacheKey = () => 'sandwake-camp-cloth-2';
  mesh(clothGeo, clothMat);
  blob((p1[0] + p2[0]) / 2 + bx / 2, (p1[1] + p2[1]) / 2 + bz / 2, 1.2);

  // Clay jars (one tipped over) and the rolled blanket (vertex-coloured, one mesh).
  const clayMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  const j1 = jarGeometry(0.55, 0.2, 11).rotateY(0.6).translate(...W(-1.9, ground(-1.9, -7.6) - 0.02, -7.6));
  const j2 = jarGeometry(0.42, 0.16, 23).rotateZ(Math.PI / 2 - 0.1).rotateY(1.1).translate(...W(-1.1, ground(-1.1, -8.3) + 0.15, -8.3));
  const bl = blanketGeometry().rotateY(0.5).translate(...W(-4.7, ground(-4.7, -3.4) + 0.17, -3.4));
  for (const g of [j1, j2, bl]) {
    g.deleteAttribute('uv');
  }
  mesh(mergeGeometries([j1.toNonIndexed(), j2.toNonIndexed(), bl.toNonIndexed()]), clayMat);
  for (const g of [j1, j2, bl]) g.dispose();
  blob(-1.9, -7.6, 0.32);
  blob(-1.1, -8.3, 0.36);
  blob(-4.7, -3.4, 0.62);

  return {
    group,
    blobs,
    cloth: { uniforms: clothUniforms },
    dispose() {
      for (const g of disposables) g.dispose();
      ashTex.dispose();
      for (const m of [ashMat, woodMat, ropeMat, clothMat, clayMat]) m.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------
// Saltglass brine pools (spec 4.6): 8 pools, 3..10 m, where local relief is under 0.15 m

/**
 * Brine pool sites (generator, pure): the flattest salt ground of the Saltglass Pan on a
 * 90 m lattice, at least 300 m apart. `{x, z, r, y}` with y the pool surface height.
 * @param {{heightAt: Function, surfaceAt: Function, regionAt: Function}} world
 * @returns {Generator<void, {x: number, z: number, r: number, y: number}[]>}
 */
export function* planBrinePools(world) {
  const cands = [];
  const L = 90;
  const m = Math.floor((CHART_HALF - CHART_MARGIN) / L);
  for (let j = -m; j <= m; j++) {
    for (let i = -m; i <= m; i++) {
      const rand = mulberry32(hash32(CONV.SEED, i, j, 81));
      const x = (i + 0.2 + 0.6 * rand()) * L;
      const z = (j + 0.2 + 0.6 * rand()) * L;
      const r = 3 + 7 * rand();
      const reg = world.regionAt(x, z);
      if (reg.index !== REGION_INDEX.saltglass || (reg.weights[reg.index] ?? 0) < 0.7) continue;
      if (world.surfaceAt(x, z) !== 'salt') continue;
      const h0 = world.heightAt(x, z);
      let lo = h0;
      let hi = h0;
      for (let k = 0; k < 8; k++) {
        const h = world.heightAt(x + Math.cos((k / 8) * TAU) * (r + 2), z + Math.sin((k / 8) * TAU) * (r + 2));
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
      if (hi - lo < 0.15) cands.push({ x, z, r, y: lo + 0.02, score: hi - lo + 0.02 * rand() });
    }
    yield;
  }
  cands.sort((a, b) => a.score - b.score);
  const out = [];
  for (const c of cands) {
    if (out.length >= 8) break;
    if (out.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < 300)) continue;
    out.push({ x: c.x, z: c.z, r: c.r, y: c.y });
  }
  return out;
}

/**
 * Brine pool meshes: a still, dark mineral-water disc (a stand-in until the water shader
 * owner takes the pools over) and a white crusted rim ring in the salt material.
 * @param {{x: number, z: number, r: number, y: number}[]} pools
 * @param {THREE.Material} saltMat
 */
function buildBrinePools(pools, saltMat) {
  const group = new THREE.Group();
  group.name = 'brine-pools';
  const water = new THREE.MeshStandardMaterial({ color: 0x4f625c, roughness: 0.04, metalness: 0 });
  const geos = [];
  for (const p of pools) {
    const disc = new THREE.CircleGeometry(p.r, 48).rotateX(-Math.PI / 2).translate(p.x, p.y - 0.01, p.z);
    const m = new THREE.Mesh(disc, water);
    m.receiveShadow = true;
    group.add(m);
    geos.push(disc);
    const rim = new THREE.TorusGeometry(p.r + 0.1, 0.22, 6, 64).rotateX(Math.PI / 2).scale(1, 0.25, 1);
    // Irregular crust: the ring's radius and height wander.
    const rp = rim.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const a = Math.atan2(rp.getZ(i), rp.getX(i));
      const k = 1 + 0.03 * Math.sin(a * 5 + p.x) + 0.02 * Math.sin(a * 13 + p.z);
      rp.setXYZ(i, rp.getX(i) * k, rp.getY(i) * (0.7 + 0.5 * (0.5 + 0.5 * Math.sin(a * 9 + p.x * 0.1))), rp.getZ(i) * k);
    }
    rim.computeVertexNormals();
    rim.translate(p.x, p.y + 0.01, p.z);
    const n = rim.attributes.position.count;
    const ao = new Float32Array(n * 4);
    const rk = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      ao.set([0.1, 0.3, 1, 0.2], i * 4);
      rk.set([PALETTE.salt, p.y, 0.3, 0], i * 4);
    }
    rim.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
    rim.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
    const rm = new THREE.Mesh(rim, saltMat);
    rm.receiveShadow = true;
    group.add(rm);
    geos.push(rim);
  }
  return {
    group,
    dispose() {
      for (const g of geos) g.dispose();
      water.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------
// System

/** World building budget behind the title screen and while a debug view is held, ms per frame. */
const TITLE_SLICE_MS = 6;
/** Slice of the first frames after an arrival (Begin, Continue, teleport), until the near ring is paved. */
const ARRIVAL_SLICE_MS = 70;
/** v2-join: title slice while the First Camp floor is not paved yet (Begin waits for it), ms. */
const PAVE_SLICE_MS = 24;
/** v2-join: longest run of arrival slices, ms of wall clock (the arrival fade hides them). */
const ARRIVAL_MAX_MS = 900;
/** v2-join: half width of the floor that must be paved on arrival, m (less than one tile). */
const NEAR_FLOOR = 30;

/** Instance capacity per archetype mesh, by type. */
const CAPACITY = [3000, 800, 3500, 4500, 600]; // look-props P3: room for the second talus set

/**
 * Screen-size LOD of a small rock: 0..2, or -1 to cull.
 * @param {number} type
 * @param {number} scale metres
 * @param {number} d distance, metres
 * @returns {number}
 */
export function rockLod(type, scale, d) {
  if (type === ROCK_TYPE.CRYSTAL) return d < 120 ? 0 : -1;
  const s = scale / Math.max(d, 1);
  const lods = LOD_DETAIL[type].length;
  let lod = s > 0.045 ? 0 : s > 0.013 ? 1 : s > (type === ROCK_TYPE.SCREE ? 0.004 : 0.0022) ? 2 : -1;
  if (lod >= lods) lod = type === ROCK_TYPE.SCREE || lod === -1 ? (s > 0.004 ? lods - 1 : -1) : lods - 1;
  return lod;
}

/**
 * Rock system: formations, pavement, small rocks, arches, colliders, First Camp dressing.
 * @param {import('../main.js').Ctx} ctx
 */
export function createScatterSystem(ctx) {
  const { scene, events } = ctx;
  // v2-props G0 3.2: scatter's own generators keep the bare heightfield (pavement, aprons and
  // chunks are defined relative to it; feeding them the standing height would recurse);
  // every other reader of ctx.world.heightAt gets the drawn ground (pavement and aprons).
  // `world` inherits everything else live from ctx.world (wind, farShadow, ...).
  const terrainHeightAt = ctx.world.heightAt;
  const world = Object.create(ctx.world);
  world.heightAt = terrainHeightAt;
  const presetName = () => ctx.quality.preset ?? ctx.quality.level ?? 'medium';
  let B = BUDGET[presetName()] ?? BUDGET.medium;
  setFormationTier(presetName());
  // Integration (wp/sand): ground-hugging rock (boulders, small rocks, crystals, salt,
  // pavement, camp props) falls into the baked far terrain shadow beyond the cascades. Tall
  // formations keep their own material without it: the bake reads the ground's shadow at a
  // fragment's xz and would shade a 100 m butte face from its foot.
  const farShadow = /** @type {any} */ (ctx.world).farShadow;
  const fs = (m) => (farShadow ? farShadow.install(m) : m);
  const rockMaterial = fs(createRockMaterial(ctx));
  const formMaterial = createRockMaterial(ctx, { formation: true });
  // The terrain's own cliffs show the same baked block relief as the mesas.
  const terrainUniforms = ctx.systems?.world?.terrain?.material?.uniforms;
  if (terrainUniforms?.uWall) terrainUniforms.uWall.value = getRockResources(ctx.renderer, ctx.quality).uniforms.tRkWall.value;
  const crystalMaterial = fs(createRockMaterial(ctx, { mode: 'crystal' }));
  const saltMaterial = fs(createRockMaterial(ctx, { mode: 'salt' }));
  const root = new THREE.Group();
  root.name = 'rocks';
  scene.add(root);

  // ---- job queue (time-sliced generators, lowest priority value first)
  /** @type {{pri: number, gen: Generator, done: (v: any) => void}[]} */
  const jobs = [];
  let clock = 0;
  function addJob(pri, gen, done) {
    let i = jobs.length;
    while (i > 0 && jobs[i - 1].pri > pri) i--;
    jobs.splice(i, 0, { pri, gen, done });
  }
  function runJobs(ms) {
    const t0 = performance.now();
    while (jobs.length && performance.now() - t0 < ms) {
      const job = jobs[0];
      const r = job.gen.next();
      if (r.done) {
        jobs.shift();
        job.done(r.value);
      }
    }
  }

  // ---- archetypes and instanced meshes
  /** @type {RockArchetype[][][]} */
  const arch = [];
  /** @type {THREE.InstancedMesh[][][]} */
  const inst = [];
  let archReady = false;
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpP = new THREE.Vector3();
  const tmpS = new THREE.Vector3();
  function* buildArchetypes() {
    for (let t = 0; t < TYPE_NAMES.length; t++) {
      arch[t] = [];
      inst[t] = [];
      for (let v = 0; v < VARIANTS[t]; v++) {
        arch[t][v] = [];
        inst[t][v] = [];
        for (let l = 0; l < LOD_DETAIL[t].length; l++) {
          const a = buildRockArchetype(t, v, LOD_DETAIL[t][l]);
          arch[t][v][l] = a;
          const cap = CAPACITY[t];
          a.geometry.setAttribute('aRock', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4));
          const m = new THREE.InstancedMesh(a.geometry, t === ROCK_TYPE.CRYSTAL ? crystalMaterial : rockMaterial, cap);
          m.name = `rock-${TYPE_NAMES[t]}-${v}-lod${l}`;
          m.count = 0;
          m.frustumCulled = false;
          m.castShadow = l <= 1;
          m.receiveShadow = true;
          useRockShadows(m, rockMaterial);
          root.add(m);
          inst[t][v][l] = m;
          yield;
        }
      }
    }
  }

  // ---- camp dressing (after archetypes)
  let camp = null;
  /** @type {THREE.DirectionalLight|null} */
  let sunLight = null;

  addJob(-10, buildArchetypes(), () => {
    archReady = true;
    camp = buildCampLook(ctx, world, rockMaterial, (t, v, l) => arch[t][v][l], { pavementTopAt }); // look-props P5 (was buildCampDressing)
    root.add(camp.group);
    instancesDirty = true;
    collidersDirty = true;
  });

  // ---- brine pools (Saltglass)
  let pools = null;
  /** Public list of brine pools {x, z, r, y} (for the water shader owner and the map). */
  const brinePools = [];
  addJob(1, planBrinePools(world), (list) => {
    brinePools.push(...list);
    pools = buildBrinePoolsLook(list, saltMaterial, ctx.world); // look-props P7 (was buildBrinePools)
    root.add(pools.group);
  });

  // ---- small-rock chunks
  /** @type {Map<string, {cx: number, cz: number, recs: Float32Array|null}>} */
  const chunks = new Map();
  let chunkCx = NaN;
  let chunkCz = NaN;
  function updateChunks(cx, cz) {
    const ccx = Math.floor(cx / CONV.CHUNK);
    const ccz = Math.floor(cz / CONV.CHUNK);
    if (ccx === chunkCx && ccz === chunkCz) return;
    chunkCx = ccx;
    chunkCz = ccz;
    const R = B.ring;
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const key = `${ccx + dx},${ccz + dz}`;
        if (chunks.has(key)) continue;
        const entry = { cx: ccx + dx, cz: ccz + dz, recs: null };
        chunks.set(key, entry);
        addJob(Math.hypot(dx, dz) * 2, generateChunkSliced(world, entry.cx, entry.cz), (recs) => {
          if (chunks.get(key) !== entry) return;
          entry.recs = recs;
          instancesDirty = true;
          collidersDirty = true;
        });
      }
    }
    for (const [key, e] of chunks) {
      if (Math.abs(e.cx - ccx) > R + 1 || Math.abs(e.cz - ccz) > R + 1) {
        chunks.delete(key);
        instancesDirty = true;
        collidersDirty = true;
      }
    }
  }

  // ---- pavement: a near ring of 48 m tiles (LOD 0 within one tile, else LOD 1) and an
  // outer ring of 96 m tiles (LOD 2) drawn with a hole where the near ring is. Tiles are
  // built separately (time-sliced) and merged into one mesh per ring.
  const paveMaterial = fs(createRockMaterial(ctx, { pavement: true }));
  const farMaterial = fs(createRockMaterial(ctx, { pavement: true, hole: true }));
  const hole = farMaterial.userData.rockUniforms.uRkHole.value;
  /** @type {Map<string, {tx: number, tz: number, lod: number, arrays: MeshArrays|null, ready: boolean, pending: boolean}>} */
  const tiles = new Map();
  const T0 = PAVE_TILE[0];
  let tileTx = NaN;
  let tileTz = NaN;
  let farTx = NaN;
  let farTz = NaN;
  const ringDirty = [false, false];
  let ringClock = -1;
  /** @type {(THREE.Mesh|null)[]} near, far */
  const ringMesh = [null, null];
  function* tileJob(tx, tz, lod) {
    if (!tileHasRock(world, tx, tz, PAVE_TILE[lod])) return null;
    return yield* buildPavementTile(world, tx, tz, lod, underLandmark);
  }
  function requestTile(key, tx, tz, lod, pri, force = false) {
    let t = tiles.get(key);
    if (t && t.pending) return;
    if (t && t.lod === lod && !force) return;
    if (!t) {
      t = { tx, tz, lod, arrays: null, ready: false, drawn: false, pending: false };
      tiles.set(key, t);
    }
    const entry = t;
    entry.pending = true;
    addJob(pri, tileJob(tx, tz, lod), (arrays) => {
      entry.pending = false;
      if (tiles.get(key) !== entry) return;
      entry.lod = lod;
      entry.arrays = arrays;
      entry.ready = true;
      ringDirty[lod === 2 ? 1 : 0] = true;
    });
  }
  function mergeRing(ring) {
    const parts = [];
    let nv = 0;
    let ni = 0;
    for (const t of tiles.values()) {
      if ((t.lod === 2) !== (ring === 1)) continue;
      t.drawn = t.ready; // (a tile with no rock on it is done too)
      if (!t.arrays) continue;
      parts.push(t.arrays);
      nv += t.arrays.position.length / 3;
      ni += t.arrays.index.length;
    }
    if (ringMesh[ring]) {
      root.remove(ringMesh[ring]);
      ringMesh[ring].geometry.dispose();
      ringMesh[ring] = null;
    }
    if (ring === 0) {
      // Cut the far ring only where the near ring is complete.
      const R = B.pave;
      let full = true;
      for (let dz = -R; dz <= R && full; dz++) for (let dx = -R; dx <= R; dx++) if (!tiles.get(`n${tileTx + dx},${tileTz + dz}`)?.ready) full = false;
      if (full) hole.set((tileTx - R) * T0, (tileTz - R) * T0, (tileTx + R + 1) * T0, (tileTz + R + 1) * T0);
    }
    if (!nv) return;
    const pos = new Float32Array(nv * 3);
    const nor = new Float32Array(nv * 3);
    const rk = new Float32Array(nv * 4);
    const ao = new Float32Array(nv * 4);
    const idx = new Uint32Array(ni);
    let ov = 0;
    let oi = 0;
    for (const a of parts) {
      pos.set(a.position, ov * 3);
      nor.set(a.normal, ov * 3);
      rk.set(a.rock, ov * 4);
      ao.set(a.ao, ov * 4);
      for (let k = 0; k < a.index.length; k++) idx[oi + k] = a.index[k] + ov;
      ov += a.position.length / 3;
      oi += a.index.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
    g.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, ring === 1 ? farMaterial : paveMaterial);
    m.name = ring === 1 ? 'pavement-far' : 'pavement-near';
    m.receiveShadow = true;
    m.castShadow = ring === 0;
    useRockShadows(m, paveMaterial);
    root.add(m);
    ringMesh[ring] = m;
  }
  /**
   * v2-join: true once every near tile within NEAR_FLOOR of a spot is built and in the drawn ring.
   * Begin used to open on a camp paved on one side of a tile line only, its props floating over
   * the other.
   */
  function nearPaved(x, z) {
    const x1 = Math.floor((x + NEAR_FLOOR) / T0);
    const z1 = Math.floor((z + NEAR_FLOOR) / T0);
    for (let tz = Math.floor((z - NEAR_FLOOR) / T0); tz <= z1; tz++) {
      for (let tx = Math.floor((x - NEAR_FLOOR) / T0); tx <= x1; tx++) if (!tiles.get(`n${tx},${tz}`)?.drawn) return false;
    }
    return true;
  }
  let paved = false;
  function updateTiles(cx, cz) {
    const ttx = Math.floor(cx / T0);
    const ttz = Math.floor(cz / T0);
    const R = B.pave;
    if (ttx !== tileTx || ttz !== tileTz) {
      tileTx = ttx;
      tileTz = ttz;
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          const lod = Math.max(Math.abs(dx), Math.abs(dz)) <= 1 ? 0 : 1;
          requestTile(`n${ttx + dx},${ttz + dz}`, ttx + dx, ttz + dz, lod, Math.hypot(dx, dz) * 1.5 - 1);
        }
      }
      for (const [key, t] of tiles) {
        if (t.lod !== 2 && (Math.abs(t.tx - ttx) > R + 1 || Math.abs(t.tz - ttz) > R + 1)) {
          tiles.delete(key);
          ringDirty[0] = true;
        }
      }
    }
    const F = PAVE_TILE[2];
    const ftx = Math.floor(cx / F);
    const ftz = Math.floor(cz / F);
    if (ftx !== farTx || ftz !== farTz) {
      farTx = ftx;
      farTz = ftz;
      const RF = B.paveFar;
      setPaveRing([paveMaterial, farMaterial], (ftx + 0.5) * F, (ftz + 0.5) * F, (RF + 0.5) * F);
      for (let dz = -RF; dz <= RF; dz++) {
        for (let dx = -RF; dx <= RF; dx++) requestTile(`f${ftx + dx},${ftz + dz}`, ftx + dx, ftz + dz, 2, 3 + Math.hypot(dx, dz));
      }
      for (const [key, t] of tiles) {
        if (t.lod === 2 && (Math.abs(t.tx - ftx) > RF + 1 || Math.abs(t.tz - ftz) > RF + 1)) {
          tiles.delete(key);
          ringDirty[1] = true;
        }
      }
    }
    // Merge at most four times a second (each merge re-uploads the ring).
    if (clock - ringClock > 0.25 && (ringDirty[0] || ringDirty[1])) {
      ringClock = clock;
      for (const r of [0, 1]) {
        if (!ringDirty[r]) continue;
        ringDirty[r] = false;
        mergeRing(r);
      }
    }
  }

  /** True inside a landmark's talus apron (no pavement there; the apron covers the ground). */
  function underLandmark(x, z) {
    // realism hook (v2-structures): the mound round a spire is blown sand, no plate rock on it.
    for (const b of BEACON_SITES) {
      const dx = x - b.x;
      const dz = z - b.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 2916 && Math.sqrt(d2) < 47 + 4 * Math.sin(Math.atan2(dz, dx) * 5 + b.x) + 2 * Math.sin(x * 0.7) * Math.sin(z * 0.6)) return true;
    }
    for (const shape of shapesAt(shapeGrid, x, z)) {
      const dx = x - shape.spec.x;
      const dz = z - shape.spec.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= /** @type {any} */ (shape).rOutMax2) continue;
      if (Math.sqrt(d2) < angLerp(shape.rOut, Math.atan2(dz, dx)) - 2) return true;
    }
    return false;
  }

  // ---- landmarks
  /** Public list for the map: `{type, x, z, r, yaw, seed}`. */
  const landmarks = [];
  /** @type {{spec: FormationSpec, shape: FormationShape|null, mesh: THREE.Mesh|null, geos: (THREE.BufferGeometry|null)[], pending: boolean[], lod: number}[]} */
  const forms = [];
  /** Shapes of the formations built so far (walkable ground on their aprons). */
  /** @type {FormationShape[]} */
  const formShapes = [];
  /** v2-props: the same shapes on a 256 m grid (height queries look at one cell). */
  /** @type {Map<number, FormationShape[]>} */
  const shapeGrid = new Map();
  const camPos = new THREE.Vector3();
  function formDistance(f) {
    return Math.max(0, Math.hypot(camPos.x - f.spec.x, camPos.z - f.spec.z) - f.spec.r * f.spec.stretch);
  }
  function requestLod(f, lod) {
    if (f.geos[lod] || f.pending[lod]) return;
    f.pending[lod] = true;
    const gen = f.spec.kind === 'arch' ? buildArchGeometry(world, f.spec, lod) : buildFormationGeometry(world, /** @type {FormationShape} */ (f.shape), lod);
    // Every landmark's coarse level first (built behind the title screen), then detail by distance.
    const pri = lod === 2 ? 0.5 + formDistance(f) / 20000 : formDistance(f) / 400 + lod;
    addJob(pri, gen, (g) => {
      f.pending[lod] = false;
      f.geos[lod] = f.spec.kind === 'arch' ? g.geometry : g;
      if (!f.mesh) {
        f.mesh = new THREE.Mesh(f.geos[lod], formMaterial);
        f.mesh.name = `landmark-${f.spec.kind}`;
        f.mesh.receiveShadow = true;
        f.mesh.frustumCulled = true;
        useRockShadows(f.mesh, formMaterial);
        root.add(f.mesh);
        f.lod = lod;
      }
    });
  }
  function* planJob() {
    const specs = yield* planLandmarks(world);
    for (const spec of specs) {
      const f = { spec, shape: null, mesh: null, geos: [null, null, null], pending: [false, false, false], lod: 2 };
      forms.push(f);
      landmarks.push({ type: spec.kind, x: spec.x, z: spec.z, r: spec.r * spec.stretch, yaw: spec.yaw, seed: spec.seed });
    }
    return specs.length;
  }
  addJob(-5, planJob(), () => {
    for (const f of forms) {
      if (f.spec.kind === 'arch') {
        const cs = archColliders(world, f.spec);
        for (let k = 0; k < cs.length; k += 3) insertCollider(staticGrid, { x: cs[k], z: cs[k + 1], r: cs[k + 2], polar: null }, cs[k + 2]);
        requestLod(f, 2);
        continue;
      }
      addJob(formDistance(f) / 500, shapeFormation(world, f.spec), (shape) => {
        f.shape = shape;
        formShapes.push(shape);
        shapeGridAdd(shapeGrid, shape);
        clearStandCache(); // v2-props G0: the landmark exclusion changed
        formContact.add(shape); f.extra = placeTalusExtra(world, shape, { skirtSurfaceY, pavementTopAt, angLerp, archetypeHeight, REC, variants: VARIANTS, apronFans }); // look-props P3
        let rMax = 0;
        for (const r of shape.block) rMax = Math.max(rMax, r);
        insertCollider(staticGrid, { x: f.spec.x, z: f.spec.z, r: rMax, polar: shape.block }, rMax);
        requestLod(f, 2);
        // Rebuild pavement tiles that were built before this apron existed.
        let ro = 0;
        for (const r of shape.rOut) ro = Math.max(ro, r);
        for (const [key, t] of tiles) {
          const T = PAVE_TILE[t.lod];
          const cx = (t.tx + 0.5) * T;
          const cz = (t.tz + 0.5) * T;
          if (Math.abs(cx - f.spec.x) < ro + T && Math.abs(cz - f.spec.z) < ro + T) requestTile(key, t.tx, t.tz, t.lod, t.lod === 2 ? 3 : 0, true);
        }
      });
    }
  });
  const talusActive = new Set();
  function updateForms() {
    const far = ctx.camera.far * 1.05;
    let talusChanged = false;
    for (const f of forms) {
      const d = formDistance(f);
      // Fallen blocks only once the formation itself is on screen.
      const near = !!f.mesh && d < 1600;
      if (f.shape && near !== talusActive.has(f)) {
        if (near) talusActive.add(f);
        else talusActive.delete(f);
        talusChanged = true;
      }
      if (!f.mesh) continue;
      const want = d < B.lod0 ? 0 : d < B.lod1 ? 1 : 2;
      requestLod(f, want);
      let show = want;
      while (show < 2 && !f.geos[show]) show++;
      if (!f.geos[show]) for (show = 2; show > 0 && !f.geos[show]; show--);
      if (f.geos[show] && f.mesh.geometry !== f.geos[show]) {
        f.mesh.geometry = f.geos[show];
        f.lod = show;
      }
      f.mesh.visible = d < far;
      f.mesh.castShadow = f.lod <= 1 && d < 2000;
      // Free the detailed levels of far formations.
      if (want === 2 && f.geos[0] && f.lod !== 0) {
        f.geos[0].dispose();
        f.geos[0] = null;
      }
      if (want === 2 && d > B.lod1 * 1.3 && f.geos[1] && f.lod !== 1) {
        f.geos[1].dispose();
        f.geos[1] = null;
      }
    }
    if (talusChanged) {
      instancesDirty = true;
      collidersDirty = true;
    }
  }

  // ---- contact shadows: one multiply-blended soft blob under every rock larger than 1 m
  // and under the camp props (spec 3.2: radius 1.3 x the rock, 0.55 at the centre).
  const blobTex = (() => {
    const n = 64;
    const data = new Uint8Array(n * n * 4);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const d = Math.hypot((i + 0.5) / n - 0.5, (j + 0.5) / n - 0.5) * 2;
        const k = 1 - smoothstep(0.15, 1, d);
        const v = Math.round(255 * (1 - 0.45 * k * k));
        data.set([v, v, v, 255], (j * n + i) * 4);
      }
    }
    const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  })();
  const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const formContact = createFormationContact(root, world, { skirtSurfaceY, angLerp, tier: presetName }); // look-props P3
  const BLOB_CAP = 1500;
  const blobs = new THREE.InstancedMesh(blobGeo, blobMat, BLOB_CAP);
  blobs.name = 'rock-contact-blobs';
  blobs.count = 0;
  blobs.frustumCulled = false;
  blobs.renderOrder = 1;
  root.add(blobs);

  // ---- instance fill
  let instancesDirty = true;
  const lastFill = new THREE.Vector3(Infinity, 0, 0);
  const prevCount = new Map();
  function pushRecords(recs, filter) {
    for (let o = 0; o < recs.length; o += REC.STRIDE) {
      if (filter && recs[o + REC.PRIORITY] >= B.density) continue;
      const type = recs[o + REC.TYPE];
      const variant = recs[o + REC.VARIANT];
      const x = recs[o + REC.X];
      const y = recs[o + REC.Y];
      const z = recs[o + REC.Z];
      const s = recs[o + REC.SCALE];
      const d = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z);
      const lod = rockLod(type, s, d);
      if (lod < 0) continue;
      const m = inst[type][variant][lod];
      if (m.count >= CAPACITY[type]) continue;
      tmpE.set(recs[o + REC.TILT_X], recs[o + REC.YAW], recs[o + REC.TILT_Z]);
      tmpQ.setFromEuler(tmpE);
      tmpP.set(x, y, z);
      tmpS.set(s, s, s);
      tmpM.compose(tmpP, tmpQ, tmpS);
      m.setMatrixAt(m.count, tmpM);
      const a = /** @type {THREE.InstancedBufferAttribute} */ (m.geometry.attributes.aRock).array;
      const k = m.count * 4;
      const hgt = arch[type][variant][lod].height * s;
      a[k] = recs[o + REC.PALETTE];
      a[k + 1] = recs[o + REC.GROUND];
      a[k + 2] = hgt;
      a[k + 3] = s;
      m.count++;
      // Contact blob for rocks larger than 1 m, within 150 m.
      const size = Math.max(hgt, s);
      const flat = Math.abs(recs[o + REC.TILT_X]) < 0.3 && Math.abs(recs[o + REC.TILT_Z]) < 0.3;
      if (size > 0.6 && flat && d < (B === BUDGET.low ? 40 : 150) && blobs.count < BLOB_CAP) {
        const r = 1.3 * arch[type][variant][lod].halfWidth * s;
        tmpE.set(recs[o + REC.TILT_X] * 0.5, recs[o + REC.YAW], recs[o + REC.TILT_Z] * 0.5);
        tmpQ.setFromEuler(tmpE);
        tmpP.set(x, recs[o + REC.GROUND] + 0.04, z);
        tmpS.set(2 * r, 1, 2 * r);
        tmpM.compose(tmpP, tmpQ, tmpS);
        blobs.setMatrixAt(blobs.count++, tmpM);
      }
    }
  }
  function refillInstances() {
    for (const byV of inst) for (const byL of byV) for (const m of byL) m.count = 0;
    blobs.count = 0;
    if (camp) for (const b of camp.blobs) blobs.setMatrixAt(blobs.count++, b);
    for (const e of chunks.values()) if (e.recs) pushRecords(e.recs, true);
    for (const f of talusActive) if (f.shape) pushRecords(f.shape.talusRecs, true);
    for (const f of talusActive) if (f.extra) pushRecords(f.extra, true); // look-props P3 (collider-free, Medium+ by priority)
    // Upload only the buffers that hold instances (or just became empty); hide empty meshes.
    for (const byV of inst) {
      for (const byL of byV) {
        for (const m of byL) {
          const before = prevCount.get(m) ?? 0;
          m.visible = m.count > 0;
          if (m.count > 0) {
            m.instanceMatrix.clearUpdateRanges();
            m.instanceMatrix.addUpdateRange(0, m.count * 16);
            m.instanceMatrix.needsUpdate = true;
            const ar = m.geometry.attributes.aRock;
            ar.clearUpdateRanges();
            ar.addUpdateRange(0, m.count * 4);
            ar.needsUpdate = true;
          }
          if (before !== m.count) prevCount.set(m, m.count);
        }
      }
    }
    blobs.visible = blobs.count > 0;
    blobs.instanceMatrix.clearUpdateRanges();
    blobs.instanceMatrix.addUpdateRange(0, Math.max(1, blobs.count) * 16);
    blobs.instanceMatrix.needsUpdate = true;
    lastFill.copy(camPos);
    instancesDirty = false;
  }

  // ---- colliders: formations and arches in a static grid (inserted once), small rocks and
  // talus blocks in a dynamic grid rebuilt when chunks or active aprons change.
  let collidersDirty = true;
  /** @type {Map<number, {x: number, z: number, r: number, polar: Float32Array|null}[]>} */
  const staticGrid = new Map();
  /** @type {Map<number, {x: number, z: number, r: number, polar: Float32Array|null}[]>} */
  const dynGrid = new Map();
  const gkey = (i, j) => (i + 32768) * 65536 + (j + 32768);
  function insertCollider(grid, c, reach) {
    const i0 = Math.floor((c.x - reach) / CONV.GRID);
    const i1 = Math.floor((c.x + reach) / CONV.GRID);
    const j0 = Math.floor((c.z - reach) / CONV.GRID);
    const j1 = Math.floor((c.z + reach) / CONV.GRID);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = gkey(i, j);
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(c);
      }
    }
  }
  function collideRecords(recs) {
    for (let o = 0; o < recs.length; o += REC.STRIDE) {
      const s = recs[o + REC.SCALE];
      const type = recs[o + REC.TYPE];
      if (s < 1.2 || type === ROCK_TYPE.SCREE) continue;
      const a = arch[type][recs[o + REC.VARIANT]][0];
      const r = 0.8 * a.halfWidth * s;
      if (r < 0.5) continue;
      insertCollider(dynGrid, { x: recs[o + REC.X], z: recs[o + REC.Z], r, polar: null }, r);
    }
  }
  function rebuildColliders() {
    dynGrid.clear();
    if (archReady) {
      for (const e of chunks.values()) if (e.recs) collideRecords(e.recs);
      for (const f of talusActive) if (f.shape) collideRecords(f.shape.talusRecs);
    }
    collidersDirty = false;
  }
  function colliderRadius(c, x, z) {
    return c.polar ? angLerp(c.polar, Math.atan2(z - c.z, x - c.x)) : c.r;
  }
  function resolvePlayer() {
    const p = ctx.state.player;
    const pos = p.position;
    const key = gkey(Math.floor(pos.x / CONV.GRID), Math.floor(pos.z / CONV.GRID));
    for (const grid of [staticGrid, dynGrid]) {
      const list = grid.get(key);
      if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        const dx = pos.x - c.x;
        const dz = pos.z - c.z;
        const d = Math.hypot(dx, dz);
        const R = colliderRadius(c, pos.x, pos.z) + CONV.PLAYER_R;
        if (d >= R || d < 1e-6) continue;
        const nx = dx / d;
        const nz = dz / d;
        pos.x = c.x + nx * R;
        pos.z = c.z + nz * R;
        const vn = p.velocity.x * nx + p.velocity.z * nz;
        if (vn < 0) {
          p.velocity.x -= vn * nx;
          p.velocity.z -= vn * nz;
        }
      }
    }
  }
  const obstaclePool = [];
  /**
   * Obstacles within r of (x, z) as circles `{x, z, r}` (pooled objects, valid until the
   * next call). Formations report their outline radius towards the query point.
   * @param {number} x
   * @param {number} z
   * @param {number} r
   * @param {{x: number, z: number, r: number}[]} out cleared and filled
   * @returns {{x: number, z: number, r: number}[]}
   */
  function obstaclesNear(x, z, r, out) {
    out.length = 0;
    const i0 = Math.floor((x - r) / CONV.GRID);
    const i1 = Math.floor((x + r) / CONV.GRID);
    const j0 = Math.floor((z - r) / CONV.GRID);
    const j1 = Math.floor((z + r) / CONV.GRID);
    let n = 0;
    for (const grid of [staticGrid, dynGrid]) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const list = grid.get(gkey(i, j));
          if (!list) continue;
          for (const c of list) {
            const cr = colliderRadius(c, x, z);
            if (Math.hypot(c.x - x, c.z - z) > cr + r) continue;
            if (out.some((o) => o.x === c.x && o.z === c.z && o.r === cr)) continue;
            const o = obstaclePool[n] ?? (obstaclePool[n] = { x: 0, z: 0, r: 0 });
            o.x = c.x;
            o.z = c.z;
            o.r = cr;
            out.push(o);
            n++;
          }
        }
      }
    }
    return out;
  }

  // ---- debug helpers (shots and review)
  let viewPose = null;
  const prevBeforeRender = scene.onBeforeRender;
  if (ctx.debug) {
    scene.onBeforeRender = function onBeforeRender(renderer, sc, camera, target) {
      prevBeforeRender.call(this, renderer, sc, camera, target);
      if (!viewPose) return;
      camera.position.set(viewPose.x, viewPose.y, viewPose.z);
      camera.lookAt(viewPose.x + viewPose.fx, viewPose.y + viewPose.fy, viewPose.z + viewPose.fz);
      if (viewPose.fov && camera.fov !== viewPose.fov) {
        camera.fov = viewPose.fov;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();
    };
    ctx.debug.rocks = {
      /**
       * Hold the camera at a fixed pose (until `release()`): eye `eye` metres above the
       * ground (or absolute `y`), yaw 0 = north, pitch > 0 looks up. The player is moved
       * 4 m behind the camera so shadows and streaming centre on the view.
       */
      view({ x, z, eye = 1.7, y, yaw = 0, pitch = 0, fov = 60 }) {
        const gy = y ?? pavementTopAt(world, x, z) + eye;
        const fx = -Math.sin(yaw) * Math.cos(pitch);
        const fz = -Math.cos(yaw) * Math.cos(pitch);
        viewPose = { x, y: gy, z, fx, fy: Math.sin(pitch), fz, fov };
        ctx.debug.teleport(x - fx * 4, z - fz * 4);
      },
      release() {
        viewPose = null;
      },
      /** Landmark list with build state, nearest first from (x, z). */
      near(x, z, kind) {
        return forms
          .filter((f) => !kind || f.spec.kind === kind)
          .map((f) => ({ kind: f.spec.kind, x: Math.round(f.spec.x), z: Math.round(f.spec.z), r: Math.round(f.spec.r), yaw: +f.spec.yaw.toFixed(3), h: Math.round(f.spec.height), lod: f.mesh ? f.lod : -1, d: Math.round(Math.hypot(f.spec.x - x, f.spec.z - z)) }))
          .sort((a, b) => a.d - b.d);
      },
      stats() {
        let tris = 0;
        let instances = 0;
        root.traverse((o) => {
          if (!o.visible || !o.geometry) return;
          const t = (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
          const n = o.isInstancedMesh ? o.count : 1;
          tris += t * n;
          if (o.isInstancedMesh) instances += o.count;
        });
        return { jobs: jobs.length, forms: forms.length, built: forms.filter((f) => f.mesh).length, chunks: chunks.size, tiles: tiles.size, instances, tris: Math.round(tris) };
      },
    };
  }

  const offQuality = events.on('quality:change', () => {
    B = BUDGET[presetName()] ?? BUDGET.medium;
    setFormationTier(presetName());
    setRockTier(formMaterial, ctx.quality);
    formContact.refresh();
    chunkCx = NaN;
    tileTx = NaN;
    farTx = NaN;
    instancesDirty = true;
  });

  // Arrivals (Begin, Continue, teleport): one long slice under the arrival fade so the near
  // pavement ring exists on the first frames, then the title-sized slice for a few seconds
  // so the rest of the ring and the near formations follow quickly instead of over ~10 s.
  let burstT = 0;
  let burstFirst = false;
  let burstAt = 0;
  const arrive = () => {
    burstT = 4;
    burstFirst = true;
    burstAt = 0;
  };
  const offStart = events.on('game:start', arrive);
  const offTeleport = events.on('player:teleport', arrive);
  // v2-props G0: install the standing height (the drawn pavement and aprons).
  // Exact (the LOD 0 mesh) for the player, camera, debug and beacon builds (`groundAt`).
  const standAt = (x, z) => walkableGroundAt(world, shapesAt(shapeGrid, x, z), x, z);
  // ctx.world.heightAt: exact within STAND_NEAR of the camera (where the LOD 0 ring is
  // drawn: player, camera, footprints, rider); beyond it the mean surface the LOD 1 and 2
  // rings draw, at one terrain sample (the worm and its effects ask ~1,700 times a frame).
  const STAND_NEAR2 = 40 * 40;
  const camP = ctx.camera?.position;
  const heightAtStand = (x, z) => {
    const dx = camP ? x - camP.x : 0;
    const dz = camP ? z - camP.z : 0;
    return walkableGroundAt(world, shapesAt(shapeGrid, x, z), x, z, dx * dx + dz * dz > STAND_NEAR2);
  };
  setStandExclude(underLandmark);
  /** @type {any} */ (ctx.world).terrainHeightAt = terrainHeightAt;
  ctx.world.heightAt = heightAtStand;


  return {
    rockMaterial,
    landmarks,
    obstaclesNear,
    brinePools,
    /**
     * Walkable ground height: the highest of the heightfield, the rock pavement and the
     * talus apron of any formation in range (the apron mesh is not in the heightfield, so
     * without it the Caller would wade through it).
     */
    groundAt: standAt,
    /** v2-join: the rock floor round a spot is fully built and drawn. */
    nearPaved,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      clock = t;
      camPos.copy(ctx.camera.position);
      // Spec 12: never more than 6 ms; the preset's slice in play. Exception: the first frame
      // of an arrival runs the near ring unsliced (hidden by the arrival fade).
      const title = ctx.state.mode === 'title';
      burstT = Math.max(0, burstT - dt);
      const slice = title && !paved ? PAVE_SLICE_MS : title || viewPose || burstT > 0 ? TITLE_SLICE_MS : B.sliceMs;
      // On the title the vista camera is elsewhere: stream around First Camp, where Begin
      // puts the Caller, so the shelf is paved before the first frame of play.
      const sx = title ? FIRST_CAMP.x : camPos.x;
      const sz = title ? FIRST_CAMP.z : camPos.z;
      updateChunks(sx, sz);
      updateTiles(sx, sz);
      if (title) paved = nearPaved(FIRST_CAMP.x, FIRST_CAMP.z);
      else if (burstFirst) paved = nearPaved(ctx.state.player.position.x, ctx.state.player.position.z);
      updateForms();
      formContact.update();
      pools?.update?.(t);
      // (Wait for the camera to reach the arrival spot: the camera system runs after this.)
      const pp = ctx.state.player.position;
      if (burstFirst && !title && Math.hypot(camPos.x - pp.x, camPos.z - pp.z) < 80) {
        // v2-join: until the ring is whole (one slice was enough for two or three tiles of nine).
        const now = performance.now();
        if (!burstAt) burstAt = now;
        if (paved || now - burstAt > ARRIVAL_MAX_MS) burstFirst = false;
        runJobs(burstFirst ? ARRIVAL_SLICE_MS : slice);
        ringClock = -1; // (show each finished tile at once, not at the next quarter second)
      } else runJobs(slice);
      if (archReady && (instancesDirty || camPos.distanceToSquared(lastFill) > 900)) refillInstances();
      if (collidersDirty) rebuildColliders();
      if (ctx.state.mode === 'foot') resolvePlayer();
      if (camp) {
        if (!sunLight) scene.traverse((o) => {
          if (o.isDirectionalLight && !sunLight) sunLight = o;
        });
        if (sunLight) {
          camp.cloth.uniforms.uClothSun.value.subVectors(sunLight.position, sunLight.target.position).normalize();
          camp.cloth.uniforms.uClothSunColor.value.copy(sunLight.color).multiplyScalar(Math.min(2, sunLight.intensity));
        }
        camp.cloth.uniforms.uClothTime.value = t;
        camp.cloth.uniforms.uClothWind.value = world.wind.strength;
      }
    },
    dispose() {
      if (ctx.world.heightAt === heightAtStand) ctx.world.heightAt = terrainHeightAt;
      if (standExclude() === underLandmark) setStandExclude(null);
      offQuality();
      offStart();
      offTeleport();
      if (ctx.debug) {
        scene.onBeforeRender = prevBeforeRender;
        delete ctx.debug.rocks;
      }
      scene.remove(root);
      for (const m of ringMesh) m?.geometry.dispose();
      paveMaterial.dispose();
      for (const f of forms) for (const g of f.geos) g?.dispose();
      for (const byV of arch) for (const byL of byV) for (const a of byL) a.geometry.dispose();
      camp?.dispose();
      rockMaterial.dispose();
      formMaterial.dispose();
      crystalMaterial.dispose();
      saltMaterial.dispose();
      pools?.dispose();
      formContact.dispose();
      farMaterial.dispose();
    },
  };
}
