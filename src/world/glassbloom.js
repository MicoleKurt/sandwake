/**
 * Glassbloom fields (spec WP2 section 6): low thickets of glass that the sand has grown on
 * interdune flats: cupped rosettes, fused fan sheets, tall blade clusters, snapped stumps and
 * a litter of fallen shards, drifted into bands along the wind. Riding a Waker through a
 * charged field emits `bloom:collect {amount: 40}` once (ride.js applies the vigor), shatters
 * the blooms near its path, and the field regrows over 180 s.
 *
 * The petals are see-through glass drawn with an order-independent blend
 * (`src + dst * transmission`, no sorting): Fresnel sky reflection, a pale sea-glass scatter
 * tint, a bright rim with an absorption line inside it so the sheets read as thick glass, a
 * smooth specular with an anisotropic streak along the growth lines, sparse point glints,
 * analytically anti-aliased edges, and an amber core that wakes at night. Each bloom grounds
 * itself with a soft contact shadow by day and an amber pool of light at night, and an
 * additive glint layer makes fields glitter from the next dune (to 1.3 km). Petals cast a
 * dithered (half-strength) shadow through a depth shader that matches their sway.
 *
 * Fields are built lazily (one per frame, nearest first, within reach of the camera) and
 * draw as many blooms as the quality preset allows (`quality:change` applies at once).
 *
 * Public: `ctx.systems.glassbloom.fields` (read-only list for the map:
 * `{x, z, r, region, charge}`), and the pure helpers below for tests.
 * @module world/glassbloom
 */
import * as THREE from 'three';
import { hash2, mulberry32 } from '../core/rng.js';
import { fogUniforms } from './sky.js';
import { WORLD_SEED } from './heightfield.js';
import { BODY } from '../worm/wormSim.js';

// ---------------------------------------------------------------------------------------
// Constants

/** Vigor restored by one pickup. */
export const BLOOM_AMOUNT = 40;
/** Seconds for a field to recharge, and for shattered blooms to be back. */
export const RECHARGE_TIME = 180;
/** Shattered blooms grow back with an ease-out over the last REGROW_TIME seconds. */
export const REGROW_TIME = 30;
/** Seconds for a bloom to shatter down to nothing. */
export const SHATTER_TIME = 0.15;
/** Blooms within this distance of the Waker's head break (the snout's flank plus 6 m). */
const SHATTER_RADIUS = 1.06 * BODY.R_TIP + 6;
/** Pickup margin beyond the field radius (about the snout's radius). */
const PICKUP_MARGIN = Math.round(BODY.R_TIP);
/** Fields to place per region id (heightfield region ids), in placement order. */
export const FIELD_QUOTA = [
  ['erg', 6],
  ['emberfall', 3],
  ['ribs', 2],
  ['narrows', 2],
  ['tharn', 1],
];
const FIELD_SPACING = 1000;
const CAMP_CLEAR = 800;
const ROCK_CLEAR = 150;
const LATTICE = 150;
const LATTICE_HALF = 5550;
/** Blooms (including shard litter) per field by quality preset. */
export const BUDGET = Object.freeze({ low: 100, medium: 200, high: 320, ultra: 420 });
/** Fields further than this from the camera are not drawn. */
const DRAW_DISTANCE = 1300;
/** Fields are built once the camera comes this close. */
const BUILD_DISTANCE = 1700;
/** Golden angle in radians (petal phyllotaxis). */
const GOLDEN = (137.5 * Math.PI) / 180;
/** Largest field radius (35 + 25), metres. */
const FIELD_R_MAX = 60;
/** Glint sprites per bloom. */
const GLINTS = 2;
const FINALE_FLARE_DELAY = 5;
const FINALE_FLARE_TIME = 10;

/** Bloom forms. */
export const KIND = Object.freeze({ rosette: 0, fan: 1, blades: 2, stump: 3, litter: 4 });

/**
 * The field sites for WORLD_SEED, precomputed with `computeBloomFields` and the dressing
 * landmarks as `avoid` (a test checks they still match), so boot does not spend ~200 ms
 * searching the chart.
 * @type {ReadonlyArray<BloomField>}
 */
export const FIELD_TABLE = Object.freeze([
  { x: 1335, z: -1311, r: 53, region: 'erg', seed: 3296330671 },
  { x: -5370, z: -4081, r: 48, region: 'erg', seed: 1713604988 },
  { x: -1792, z: -2242, r: 38, region: 'erg', seed: 2162890509 },
  { x: -3780, z: -2240, r: 59, region: 'erg', seed: 579902682 },
  { x: -1672, z: 2399, r: 44, region: 'erg', seed: 1297619563 },
  { x: 173, z: 2111, r: 56, region: 'erg', seed: 4009861176 },
  { x: 3473, z: 3310, r: 53, region: 'emberfall', seed: 164178377 },
  { x: 5227, z: 3323, r: 55, region: 'emberfall', seed: 2885072790 },
  { x: 3717, z: 4373, r: 42, region: 'emberfall', seed: 3586014503 },
  { x: -4500, z: 4468, r: 55, region: 'ribs', seed: 1952955124 },
  { x: -3461, z: 2245, r: 58, region: 'ribs', seed: 2519679109 },
  { x: 1769, z: 5274, r: 49, region: 'narrows', seed: 819252818 },
  { x: -439, z: 3732, r: 50, region: 'narrows', seed: 1385977827 },
  { x: 4016, z: -5373, r: 54, region: 'tharn', seed: 4249214384 },
]);

// ---------------------------------------------------------------------------------------
// Pure logic

/**
 * @typedef {Object} BloomField
 * @property {number} x
 * @property {number} z
 * @property {number} r       radius, metres
 * @property {string} region  heightfield region id
 * @property {number} seed    per-field seed
 */

/**
 * Choose the glassbloom field sites for the whole chart. Pure and deterministic.
 * @param {{ heightAt: Function, normalAt: Function, surfaceAt: Function,
 *           rockDistance: Function, regionAt: Function }} world
 * @param {number} seed world seed
 * @param {ReadonlyArray<{x: number, z: number, r: number}>} [avoid] sites a field must keep
 *   clear of (dressing landmarks: Ribs skeletons, ruins, wrecks, the oasis), by their radius
 *   plus the largest field radius
 * @returns {BloomField[]}
 */
export function computeBloomFields(world, seed, avoid = []) {
  const n = { x: 0, y: 0, z: 0 };
  /** @type {Record<string, Array<{x: number, z: number, weight: number, score: number}>>} */
  const cand = {};
  for (const [id] of FIELD_QUOTA) cand[id] = [];
  const steps = Math.floor((2 * LATTICE_HALF) / LATTICE);
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const x = -LATTICE_HALF + i * LATTICE + (hash2(i, j, seed ^ 0x6b10) - 0.5) * 80;
      const z = -LATTICE_HALF + j * LATTICE + (hash2(j, i, seed ^ 0x2f77) - 0.5) * 80;
      if (x * x + z * z < CAMP_CLEAR * CAMP_CLEAR) continue;
      const reg = world.regionAt(x, z);
      const list = cand[reg.id];
      const weight = reg.weights[reg.index];
      if (!list || weight < 0.45) continue;
      if (world.surfaceAt(x, z) !== 'sand') continue;
      if (world.normalAt(x, z, n).y <= 0.96) continue;
      const h0 = world.heightAt(x, z);
      let relief = 0;
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        relief = Math.max(relief, Math.abs(world.heightAt(x + 28 * Math.cos(a), z + 28 * Math.sin(a)) - h0));
      }
      if (relief > 3.5) continue;
      list.push({ x, z, weight, score: hash2(i, j, seed ^ 0x51ed) - relief * 0.08 });
    }
  }
  /** @type {BloomField[]} */
  const out = [];
  // Strict pass first; a region short of candidates relaxes weight, spacing, then rock clearance.
  const passes = [
    { minWeight: 0.6, spacing: FIELD_SPACING, rockClear: ROCK_CLEAR },
    { minWeight: 0.45, spacing: FIELD_SPACING * 0.7, rockClear: ROCK_CLEAR },
    { minWeight: 0.45, spacing: FIELD_SPACING * 0.7, rockClear: ROCK_CLEAR * 0.5 },
  ];
  /** @type {Record<string, number>} */
  const placed = {};
  for (const pass of passes) {
    for (const [id, quota] of FIELD_QUOTA) {
      const list = cand[id].sort((a, b) => b.score - a.score);
      placed[id] = placed[id] ?? 0;
      for (const c of list) {
        if (placed[id] >= quota) break;
        if (c.weight < pass.minWeight) continue;
        if (out.some((f) => (f.x - c.x) ** 2 + (f.z - c.z) ** 2 < pass.spacing * pass.spacing)) continue;
        if (world.rockDistance(c.x, c.z) <= pass.rockClear) continue;
        if (avoid.some((a) => (a.x - c.x) ** 2 + (a.z - c.z) ** 2 < (a.r + FIELD_R_MAX) ** 2)) continue;
        const s = (seed ^ Math.imul(out.length + 1, 0x9e3779b1)) >>> 0;
        out.push({ x: Math.round(c.x), z: Math.round(c.z), r: Math.round(35 + 25 * hash2(out.length, 7, seed)), region: id, seed: s });
        placed[id]++;
      }
    }
  }
  return out;
}

/**
 * Field sites for a world: the precomputed table for WORLD_SEED, computed otherwise.
 * @param {Parameters<typeof computeBloomFields>[0]} world
 * @param {number} seed
 * @param {Parameters<typeof computeBloomFields>[2]} [avoid] dressing landmarks (the table was
 *   computed with WORLD_SEED's)
 * @returns {BloomField[]}
 */
export function bloomFieldsFor(world, seed, avoid = []) {
  if (seed === WORLD_SEED) return FIELD_TABLE.map((f) => ({ ...f }));
  return computeBloomFields(world, seed, avoid);
}

/**
 * Field charge after `dt` seconds of recharging (0..1 over RECHARGE_TIME).
 * @param {number} charge
 * @param {number} dt
 * @returns {number}
 */
export function stepCharge(charge, dt) {
  return Math.min(1, charge + dt / RECHARGE_TIME);
}

/**
 * Visible scale of a bloom `age` seconds after it shattered (negative age = intact).
 * Shrinks to 0 over SHATTER_TIME, stays gone, then grows back with an ease-out over the
 * last REGROW_TIME seconds of the recharge. Mirrors the vertex shader.
 * @param {number} age
 * @returns {number}
 */
export function bloomScale(age) {
  if (age < 0) return 1;
  const gone = 1 - Math.min(1, age / SHATTER_TIME);
  const g = Math.min(1, Math.max(0, (age - (RECHARGE_TIME - REGROW_TIME)) / REGROW_TIME));
  const grow = 1 - (1 - g) * (1 - g) * (1 - g);
  return Math.max(gone, grow);
}

/**
 * Whether a point is inside a field's pickup disc.
 * @param {BloomField} f
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
export function inPickupRange(f, x, z) {
  const r = f.r + PICKUP_MARGIN;
  return (x - f.x) ** 2 + (z - f.z) ** 2 <= r * r;
}

/**
 * Bloom layout of one field: elongated drifts of clumps along a field-wide wind axis,
 * denser and taller toward the centre, with shard litter between them. Blooms are ordered
 * so that the innermost drifts come first: a lower quality budget (a prefix of the same
 * list) keeps fewer, still dense drifts rather than thinning every drift.
 * @param {BloomField} f
 * @param {number} count
 * @returns {Array<{x: number, z: number, h: number, petals: number, yaw: number, kind: number}>}
 */
export function layoutField(f, count) {
  const rnd = mulberry32(f.seed);
  const axis = rnd() * Math.PI;
  const ax = Math.cos(axis);
  const az = Math.sin(axis);
  const clumps = [];
  const nc = 9 + Math.floor(rnd() * 5);
  for (let i = 0; i < nc; i++) {
    const a = rnd() * Math.PI * 2;
    const r = f.r * 0.62 * Math.pow(rnd(), 0.8);
    clumps.push({ x: f.x + Math.cos(a) * r, z: f.z + Math.sin(a) * r, s: 1.1 + rnd() * 2.2, rank: 0 });
  }
  clumps
    .map((c, i) => ({ i, d: Math.hypot(c.x - f.x, c.z - f.z) }))
    .sort((a, b) => a.d - b.d)
    .forEach((e, k) => (clumps[e.i].rank = k / nc));
  const total = Math.max(count, BUDGET.ultra);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd() * 0.97)) * Math.cos(rnd() * Math.PI * 2);
  const out = [];
  for (let i = 0; i < total; i++) {
    let x;
    let z;
    const pick = rnd();
    let kind;
    let key;
    if (pick < 0.13) {
      // Shard litter, anywhere in the field.
      const a = rnd() * Math.PI * 2;
      const r = f.r * Math.pow(rnd(), 0.6);
      x = f.x + Math.cos(a) * r;
      z = f.z + Math.sin(a) * r;
      kind = KIND.litter;
      key = rnd() * 1.1;
    } else {
      // In a drift: stretched along the field's wind axis.
      const c = clumps[Math.floor(rnd() * nc)];
      key = c.rank + rnd() * 0.25;
      const u = gauss() * c.s * 1.5;
      const v = gauss() * c.s * 0.55;
      x = c.x + ax * u - az * v;
      z = c.z + az * u + ax * v;
      const k = rnd();
      kind = k < 0.5 ? KIND.rosette : k < 0.7 ? KIND.fan : k < 0.9 ? KIND.blades : KIND.stump;
    }
    const d = Math.hypot(x - f.x, z - f.z) / f.r;
    let h = (0.35 + 1.05 * Math.pow(rnd(), 1.3)) * (1.05 - 0.45 * Math.min(1, d));
    const pr = rnd();
    let petals;
    if (kind === KIND.rosette) petals = 5 + Math.floor(pr * 5);
    else if (kind === KIND.fan) petals = 3 + Math.floor(pr * 4);
    else if (kind === KIND.blades) {
      petals = 6 + Math.floor(pr * 9);
      h = Math.min(1.5, h * 1.25);
    } else if (kind === KIND.stump) {
      petals = 2 + Math.floor(pr * 3);
      h *= 0.45;
    } else {
      petals = 1 + Math.floor(pr * 3);
      h = 0.05 + 0.1 * h;
    }
    out.push({ x, z, h, petals, yaw: rnd() * Math.PI * 2, kind, key });
  }
  out.sort((p, q) => p.key - q.key);
  return out.slice(0, count).map(({ key, ...b }) => b);
}

/**
 * Petal instances of one bloom (shape parameters fed to the petal shader).
 * @param {{h: number, petals: number, yaw: number, kind: number}} b
 * @param {() => number} rnd
 * @returns {Array<{ox: number, oz: number, yaw: number, scale: number, lean: number, twist: number, width: number}>}
 */
export function bloomPetals(b, rnd) {
  const out = [];
  const n = b.petals;
  for (let p = 0; p < n; p++) {
    const f = p / Math.max(1, n - 1);
    let yaw = b.yaw + p * GOLDEN;
    let off = 0.04;
    let scale;
    let lean;
    let twist = (rnd() - 0.5) * 0.5;
    let width = 1;
    if (b.kind === KIND.fan) {
      // Fused sheets fanned out to one side.
      yaw = b.yaw + (f - 0.5) * 1.2 + (rnd() - 0.5) * 0.15;
      off = 0.03;
      scale = b.h * (0.85 + 0.3 * rnd());
      lean = 0.22 + 0.4 * Math.abs(f - 0.5) + 0.1 * rnd();
      width = 1.6 + 0.5 * rnd();
      twist *= 0.4;
    } else if (b.kind === KIND.blades) {
      // Tall narrow blades, mostly upright.
      off = 0.05 + 0.05 * rnd();
      scale = b.h * (0.7 + 0.5 * rnd());
      lean = 0.03 + 0.32 * rnd();
      width = 0.3 + 0.18 * rnd();
      twist *= 1.6;
    } else if (b.kind === KIND.stump) {
      // Snapped stumps: short, wide, splayed.
      scale = b.h * (0.6 + 0.5 * rnd());
      lean = 0.2 + 0.6 * rnd();
      width = 1.3 + 0.4 * rnd();
      twist *= 2;
    } else if (b.kind === KIND.litter) {
      // Fallen shards lying flat in the sand.
      yaw = rnd() * Math.PI * 2;
      off = 0.08 + 0.3 * rnd();
      scale = b.h * (0.8 + 0.5 * rnd());
      lean = 1.38 + 0.14 * rnd();
      width = 0.7 + 0.8 * rnd();
      twist *= 2;
    } else {
      scale = b.h * (1.05 - 0.35 * f) * (0.85 + 0.3 * rnd());
      lean = 0.12 + 0.75 * f + 0.12 * rnd();
    }
    const oa = b.yaw + p * GOLDEN * 1.7;
    out.push({ ox: Math.cos(oa) * off, oz: Math.sin(oa) * off, yaw, scale, lean, twist, width });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Geometry

/** One petal: a cupped curved sheet, base at the origin, rising along +Y, tip curling to +Z. */
function buildPetalGeometry() {
  const AC = 3; // quads across
  const AL = 6; // quads along
  const pos = [];
  const uv = [];
  const idx = [];
  let y = 0;
  let z = 0;
  const spine = [];
  for (let j = 0; j <= AL; j++) {
    const t = j / AL;
    spine.push({ y, z, t, phi: 1.0 * t * t });
    const phi = 1.0 * t * t;
    y += Math.cos(phi) / AL;
    z += Math.sin(phi) / AL;
  }
  for (let j = 0; j <= AL; j++) {
    const { y: sy, z: sz, t, phi } = spine[j];
    const w = 0.34 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + 0.88 * t)), 0.75) + 0.015;
    for (let i = 0; i <= AC; i++) {
      const s = (i / AC) * 2 - 1;
      const cup = -0.45 * w * (1 - s * s);
      // Cup displaces along the sheet normal (perpendicular to the spine in the y-z plane).
      pos.push(s * w * 0.5, sy - Math.sin(phi) * cup, sz + Math.cos(phi) * cup);
      uv.push(s, t);
    }
  }
  for (let j = 0; j < AL; j++) {
    for (let i = 0; i < AC; i++) {
      const a = j * (AC + 1) + i;
      const b = a + 1;
      const c = a + AC + 1;
      const d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Unit quad in x-y (-1..1) for sprites and decals. */
function buildQuad() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

// ---------------------------------------------------------------------------------------
// Shaders

const SCALE_GLSL = /* glsl */ `
float bloomScale( float age ) {
	if ( age < 0.0 ) return 1.0;
	float gone = 1.0 - clamp( age / ${SHATTER_TIME.toFixed(3)}, 0.0, 1.0 );
	float g = clamp( ( age - ${(RECHARGE_TIME - REGROW_TIME).toFixed(1)} ) / ${REGROW_TIME.toFixed(1)}, 0.0, 1.0 );
	return max( gone, 1.0 - ( 1.0 - g ) * ( 1.0 - g ) * ( 1.0 - g ) );
}
`;

const PETAL_TRANSFORM = /* glsl */ `
attribute vec4 iBase;   // x, y, z, yaw
attribute vec4 iShape;  // scale, lean, twist, phase
attribute float iWidth;
attribute float iShatter;
uniform float uTime;
uniform vec3 uPlayer;
uniform vec2 uWind;     // direction * strength
${SCALE_GLSL}
mat3 petalBasis() {
	float cl = cos( iShape.y ), sl = sin( iShape.y );
	float cy = cos( iBase.w ), sy = sin( iBase.w );
	float ct = cos( iShape.z ), st = sin( iShape.z );
	mat3 twist = mat3( ct, st, 0.0, -st, ct, 0.0, 0.0, 0.0, 1.0 );
	mat3 lean = mat3( 1.0, 0.0, 0.0, 0.0, cl, sl, 0.0, -sl, cl );
	mat3 yaw = mat3( cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy );
	return yaw * lean * twist;
}
vec3 petalWorld( vec3 p, mat3 B, out float scaleOut ) {
	float s = iShape.x * bloomScale( iShatter < 0.0 ? -1.0 : uTime - iShatter );
	scaleOut = s;
	vec3 w = B * ( p * vec3( iWidth, 1.0, 1.0 ) * s );
	float h = max( w.y, 0.0 );
	// Wind sway: tips move, roots stay.
	float sway = sin( uTime * 1.9 + iShape.w ) * 0.6 + sin( uTime * 3.7 + iShape.w * 1.7 ) * 0.4;
	w.xz += uWind * ( 0.03 + 0.05 * sway ) * h * h;
	// Petals within 1 m of a walking Caller bend away about 10 degrees.
	vec2 away = iBase.xz - uPlayer.xz;
	float d = length( away );
	w.xz += ( away / max( d, 1e-3 ) ) * h * 0.18 * ( 1.0 - smoothstep( 0.4, 1.0, d ) );
	return w + iBase.xyz;
}
`;

const PETAL_VERT = /* glsl */ `
${PETAL_TRANSFORM}
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vSideW;
varying vec2 vUv2;
varying float vScale;
varying float vSeed;
#include <fog_pars_vertex>
void main() {
	mat3 B = petalBasis();
	float s;
	vec3 wp = petalWorld( position, B, s );
	vScale = s;
	vSeed = iShape.w;
	vWorldPos = wp;
	vNormalW = normalize( B * vec3( normal.x / iWidth, normal.yz ) );
	vSideW = B * vec3( 1.0, 0.0, 0.0 );
	vUv2 = uv;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;

const GLASS_COMMON = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 uHorizon;
uniform float uNight;
uniform float uGlow;
const vec3 TINT = vec3( 0.275, 0.693, 0.552 );   // #8FD9C4 (linear)
const vec3 AMBER = vec3( 1.0, 0.565, 0.147 );    // #FFC66B (linear)
const vec3 EMBER = vec3( 1.0, 0.4, 0.06 );       // deeper amber for the night glow
vec3 skyReflect( vec3 R ) {
	vec3 sky = mix( uHorizon, uSkyColor * 0.55, smoothstep( 0.0, 0.7, R.y ) );
	return mix( uGroundColor * 0.35, sky, smoothstep( -0.15, 0.05, R.y ) );
}
vec3 gHash3( vec2 p ) {
	vec3 q = vec3( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ), dot( p, vec2( 419.2, 371.9 ) ) );
	return fract( sin( q ) * 43758.5453 );
}
`;

const PETAL_FRAG = /* glsl */ `
${GLASS_COMMON}
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vSideW;
varying vec2 vUv2;
varying float vScale;
varying float vSeed;
#include <fog_pars_fragment>
void main() {
	if ( vScale < 0.02 ) discard;
	vec3 N = normalize( vNormalW );
	vec3 V = normalize( cameraPosition - vWorldPos );
	if ( dot( N, V ) < 0.0 ) N = -N;
	// Growth lines across the sheet bend the reflection a little.
	float lines = sin( vUv2.y * 46.0 + vUv2.x * 3.0 ) * 0.5 + sin( vUv2.y * 113.0 ) * 0.25;
	N = normalize( N + vec3( 0.0, 0.05, 0.0 ) * lines );
	float NdV = clamp( dot( N, V ), 0.0, 1.0 );
	vec3 L = uSunDir;
	vec3 R = reflect( -V, N );
	float F = 0.04 + 0.96 * pow( 1.0 - NdV, 5.0 );
	float ex = abs( vUv2.x );
	float edge = smoothstep( 0.6, 1.0, ex ) + smoothstep( 0.78, 1.0, vUv2.y ) * 0.7;
	vec3 sunGround = uSunColor * max( L.y, 0.0 );
	// Light scattered inside the glass: a pale sea-glass tint, strongest in the thick edges,
	// the tip and the growth lines, and when the sun shines through toward the viewer.
	vec3 scatter = TINT * ( sunGround * 0.035 + uSkyColor * 0.05 ) * ( 0.5 + edge + max( lines, 0.0 ) * 0.4 );
	scatter += uSunColor * TINT * pow( max( dot( -V, L ), 0.0 ), 8.0 ) * 0.25;
	vec3 col = skyReflect( R ) * F + scatter * ( 1.0 - F );
	// Smooth sun specular, plus an anisotropic streak along the growth direction.
	col += uSunColor * pow( max( dot( R, L ), 0.0 ), 120.0 ) * 4.0;
	vec3 T = normalize( cross( normalize( vSideW ), N ) );
	vec3 H = normalize( L + V );
	float tdh = dot( T, H );
	float streak = pow( sqrt( max( 1.0 - tdh * tdh, 0.0 ) ), 160.0 ) * ( 0.55 + 0.45 * lines );
	col += uSunColor * streak * 0.8 * max( L.y, 0.0 );
	// Point glints: a few tiny facets per petal, soft dots that flash as the view moves.
	vec2 gc = vUv2 * vec2( 20.0, 60.0 );
	vec2 gfw = fwidth( gc );
	float gFade = 1.0 - smoothstep( 0.25, 0.6, max( gfw.x, gfw.y ) );
	if ( gFade > 0.0 ) {
		vec2 cell = floor( gc );
		vec3 h = gHash3( cell + vSeed * 7.13 );
		vec2 fp = fract( gc ) - 0.5 - ( h.yz - 0.5 ) * 0.5;
		float dotMask = exp( - dot( fp, fp ) * 40.0 ) * step( 0.9, h.x );
		vec3 gN = normalize( N + ( gHash3( cell * 1.37 + vSeed ) - 0.5 ) * 0.7 );
		float gl = pow( max( dot( reflect( -V, gN ), L ), 0.0 ), 220.0 );
		col += uSunColor * gl * dotMask * gFade * 22.0;
	}
	// Thickness: a bright rim on the sheet's edge and a darker absorption line inside it.
	float rim = smoothstep( 0.84, 0.97, ex );
	float absorb = exp( - pow( ( ex - 0.78 ) / 0.05, 2.0 ) );
	col += ( skyReflect( reflect( -V, normalize( N + vSideW * sign( vUv2.x ) * 0.6 ) ) ) * 0.5 + TINT * sunGround * 0.12 ) * rim;
	col *= 1.0 - 0.3 * absorb;
	float coreMask = 1.0 - smoothstep( 0.0, 0.45, vUv2.y );
	col += EMBER * coreMask * ( 0.1 + 0.9 * uNight ) * uGlow * 0.3;
	// Transmission: what lies behind shows through, less at grazing angles, in the rim and
	// the absorption line.
	float trans = ( 1.0 - F ) * ( 0.62 - 0.25 * min( edge, 1.0 ) ) * ( 1.0 - 0.35 * absorb ) * ( 1.0 - 0.3 * rim );
	// Analytic edge anti-aliasing: fade to pass-through over about 1.5 px at the outline.
	float aa = clamp( ( 1.0 - ex ) / max( fwidth( vUv2.x ) * 1.5, 1e-4 ), 0.0, 1.0 );
	col *= aa;
	trans = mix( 1.0, trans, aa );
	// Fog for "src + dst * trans" blending: the destination is already fogged, so this
	// fragment adds only its own share of in-scatter. Run the shared fog chunk twice to
	// recover the in-scatter colour and the transmittance.
	gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 );
	#include <fog_fragment>
	vec3 fogAdd = gl_FragColor.rgb;
	gl_FragColor = vec4( 1.0 );
	#include <fog_fragment>
	vec3 keep = gl_FragColor.rgb - fogAdd;
	gl_FragColor = vec4( col * keep + fogAdd * ( 1.0 - trans ), trans );
}
`;

const CORE_VERT = /* glsl */ `
attribute vec4 iBase;
attribute vec4 iShape;
attribute float iShatter;
uniform float uTime;
varying vec3 vWorldPos;
varying vec3 vNormalW;
${SCALE_GLSL}
#include <fog_pars_vertex>
void main() {
	float s = iShape.x * bloomScale( iShatter < 0.0 ? -1.0 : uTime - iShatter );
	vec3 wp = iBase.xyz + position * vec3( 0.075, 0.05, 0.075 ) * s + vec3( 0.0, 0.015 * s, 0.0 );
	vWorldPos = wp;
	vNormalW = normal;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;

const CORE_FRAG = /* glsl */ `
${GLASS_COMMON}
varying vec3 vWorldPos;
varying vec3 vNormalW;
#include <fog_pars_fragment>
void main() {
	vec3 N = normalize( vNormalW );
	vec3 V = normalize( cameraPosition - vWorldPos );
	vec3 R = reflect( -V, N );
	float F = 0.04 + 0.96 * pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 5.0 );
	vec3 light = uSkyColor * 0.4 + uSunColor * max( dot( N, uSunDir ), 0.0 ) * 0.4;
	vec3 body = AMBER * 0.35 * light;
	vec3 col = mix( body, skyReflect( R ), F ) + uSunColor * pow( max( dot( R, uSunDir ), 0.0 ), 200.0 ) * 4.0;
	// Amber, held below white so the tone mapper keeps its hue.
	col += EMBER * ( 0.1 + 0.9 * uNight ) * uGlow * 0.75;
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// Ground decals: one flat quad per bloom, sharing the cores' per-bloom attributes. The
// contact shadow multiplies the sand by day; the amber pool adds light at night.
const DECAL_VERT = /* glsl */ `
attribute vec4 iBase;
attribute vec4 iShape;
attribute float iShatter;
uniform float uTime;
uniform float uSize;
varying vec2 vUv;
varying float vS;
varying float vDist;
${SCALE_GLSL}
void main() {
	float s = iShape.x > 0.0 ? bloomScale( iShatter < 0.0 ? -1.0 : uTime - iShatter ) : 0.0;
	vS = s;
	vUv = position.xy;
	vec3 wp = iBase.xyz + vec3( position.x, 0.0, position.y ) * iShape.x * uSize + vec3( 0.0, 0.06, 0.0 );
	vDist = length( cameraPosition - wp );
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
}
`;

const CONTACT_FRAG = /* glsl */ `
uniform float uNight;
varying vec2 vUv;
varying float vS;
varying float vDist;
void main() {
	float d = length( vUv );
	if ( d >= 1.0 || vS <= 0.0 ) discard;
	float a = ( 1.0 - smoothstep( 0.15, 1.0, d ) ) * 0.38 * vS * ( 1.0 - uNight ) * ( 1.0 - smoothstep( 250.0, 700.0, vDist ) );
	// Glass casts a cool, partly filled shadow.
	gl_FragColor = vec4( vec3( 1.0 ) - a * vec3( 1.0, 0.86, 0.78 ), 1.0 );
}
`;

const POOL_FRAG = /* glsl */ `
uniform float uNight;
uniform float uGlow;
varying vec2 vUv;
varying float vS;
varying float vDist;
void main() {
	float d = length( vUv );
	if ( d >= 1.0 || vS <= 0.0 ) discard;
	float g = exp( - d * d * 4.0 ) * ( 1.0 - smoothstep( 0.7, 1.0, d ) );
	vec3 col = vec3( 1.0, 0.45, 0.1 ) * g * vS * uGlow * uNight * 0.03 * ( 1.0 - smoothstep( 600.0, 1200.0, vDist ) );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

// Glint sprites: a couple of tiny facets per bloom, each a soft star that flashes when its
// random facet normal mirrors the sun (or moon) into the eye; never thinner than ~2 px, so
// a field glitters from the next dune.
const GLINT_VERT = /* glsl */ `
attribute vec4 iG;        // x, y, z, seed
attribute float iShatter;
uniform float uTime;
uniform float uTanHalfFov;
uniform float uViewportH;
varying vec2 vUv;
varying float vI;
${SCALE_GLSL}
uniform vec3 uSunDir;
uniform float uFogDensity;
uniform float uStorm;
float gH( float n ) { return fract( sin( n ) * 43758.5453 ); }
void main() {
	vec3 toCam = cameraPosition - iG.xyz;
	float dist = max( length( toCam ), 0.5 );
	vec3 V = toCam / dist;
	float sd = iG.w;
	// Mostly steep facets, like the sheets they sit on.
	vec3 n = normalize( vec3( gH( sd * 1.3 ) - 0.5, 0.75 * gH( sd * 2.7 ) - 0.1, gH( sd * 4.1 ) - 0.5 ) );
	vec3 R = reflect( -V, n );
	float g = smoothstep( 0.7, 0.99, dot( R, uSunDir ) );
	g *= g;
	float tw = 0.55 + 0.45 * sin( uTime * ( 2.5 + 4.0 * gH( sd * 5.9 ) ) + sd * 31.0 );
	float alive = bloomScale( iShatter < 0.0 ? -1.0 : uTime - iShatter );
	vI = g * tw * alive * ( 1.0 - smoothstep( 1000.0, ${DRAW_DISTANCE.toFixed(1)}, dist ) );
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float size0 = max( 0.025, 3.5 * px );
	// Conserve energy once the sprite is held at its minimum screen size (a distant field is
	// a faint glitter, not a blown-out blob), and let the air take it: fog and storm dust.
	float grow = 0.2 / size0;
	vI *= min( 1.0, grow * grow );
	float fd = uFogDensity * dist;
	vI *= exp( - fd * fd ) * ( 1.0 - uStorm );
	float size = size0 * ( vI > 0.002 ? 1.0 : 0.0 );
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vUv = position.xy;
	vec3 wp = iG.xyz + V * 0.05 + ( right * position.x + up * position.y ) * size;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
}
`;

const GLINT_FRAG = /* glsl */ `
uniform vec3 uSunColor;
uniform float uNight;
varying vec2 vUv;
varying float vI;
void main() {
	if ( vI <= 0.002 ) discard;
	float r2 = dot( vUv, vUv );
	float star = exp( - r2 * 7.0 ) + 0.35 * exp( - abs( vUv.x ) * 14.0 - vUv.y * vUv.y * 2.0 ) + 0.35 * exp( - abs( vUv.y ) * 14.0 - vUv.x * vUv.x * 2.0 );
	star *= 1.0 - smoothstep( 0.6, 1.0, sqrt( r2 ) );
	// By night the glints take the blooms' own amber, not a white flash.
	vec3 col = mix( uSunColor, vec3( 1.0, 0.55, 0.2 ) * 0.25, uNight ) * star * vI * 16.0;
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// System

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createGlassbloomSystem(ctx) {
  const { scene, camera, world, events } = ctx;
  const presetOf = () => ctx.quality?.preset ?? 'medium';
  let perField = BUDGET[presetOf()] ?? BUDGET.medium;

  /** Shard burst look; registered with the particle system on first use (it is created later). */
  const SHARD = {
    count: 14,
    life: 0.9,
    size0: 0.09,
    size1: 0.05,
    speed: 4.5,
    up: 4,
    spread: 0.4,
    inherit: 0.15,
    drag: 0.4,
    gravity: -9.81,
    windFollow: 0.05,
    alpha: 0.95,
    color: [0.55, 0.92, 0.82],
  };
  let shardReady = false;

  // main.js computes the sites once (clear of the dressing landmarks) and shares them.
  const fieldDefs = /** @type {any} */ (world).bloomFields ?? bloomFieldsFor(world, world.seed);
  const petalGeo = buildPetalGeometry();
  const coreGeo = new THREE.SphereGeometry(1, 10, 7);
  const quadGeo = buildQuad();

  const shared = {
    uTime: { value: 0 },
    uPlayer: { value: new THREE.Vector3(1e6, 0, 1e6) },
    uWind: { value: new THREE.Vector2() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uSkyColor: { value: new THREE.Color() },
    uGroundColor: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uNight: { value: 0 },
    uTanHalfFov: { value: 0.6 },
    uViewportH: { value: 900 },
  };
  const drawSize = new THREE.Vector2();

  function glassMaterial(name, vertexShader, fragmentShader, see) {
    const m = new THREE.ShaderMaterial({
      name,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...fogUniforms() },
      vertexShader,
      fragmentShader,
      side: THREE.DoubleSide,
      fog: true,
    });
    if (see) {
      // out = src + dst * srcAlpha: reflection and scatter add, the scene behind is
      // attenuated by the transmission. Order independent, so no sorting is needed.
      m.transparent = true;
      m.depthWrite = false;
      m.blending = THREE.CustomBlending;
      m.blendEquation = THREE.AddEquation;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.SrcAlphaFactor;
    }
    Object.assign(m.uniforms, shared, { uGlow: { value: 1 } });
    return m;
  }

  function depthMaterial() {
    const m = new THREE.MeshDepthMaterial();
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = shared.uTime;
      shader.uniforms.uPlayer = shared.uPlayer;
      shader.uniforms.uWind = shared.uWind;
      shader.vertexShader = PETAL_TRANSFORM + shader.vertexShader.replace(
        '#include <begin_vertex>',
        'float sw_s; vec3 transformed = petalWorld( position, petalBasis(), sw_s );',
      ).replace('#include <project_vertex>', 'vec4 mvPosition = viewMatrix * vec4( transformed, 1.0 ); gl_Position = projectionMatrix * mvPosition;');
      // Glass lets most light through: a checkerboard of shadow texels, softened by the
      // shadow filter, gives a half-strength shadow.
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'void main() {\n\tif ( mod( floor( gl_FragCoord.x ) + floor( gl_FragCoord.y ), 2.0 ) < 0.5 ) discard;',
      );
    };
    m.customProgramCacheKey = () => 'sandwake-glassbloom-depth-2';
    return m;
  }
  const petalDepth = depthMaterial();

  const contactMat = new THREE.ShaderMaterial({
    name: 'sandwake-glassbloom-contact',
    uniforms: { uTime: shared.uTime, uNight: shared.uNight, uSize: { value: 0.95 } },
    vertexShader: DECAL_VERT,
    fragmentShader: CONTACT_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
  const glintMat = new THREE.ShaderMaterial({
    name: 'sandwake-glassbloom-glint',
    uniforms: {
      uTime: shared.uTime,
      uTanHalfFov: shared.uTanHalfFov,
      uViewportH: shared.uViewportH,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uNight: shared.uNight,
      uFogDensity: { value: 0 },
      uStorm: { value: 0 },
    },
    vertexShader: GLINT_VERT,
    fragmentShader: GLINT_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  /**
   * @typedef {Object} FieldRuntime
   * @property {BloomField} def
   * @property {number} charge
   * @property {boolean} built
   * @property {THREE.Mesh[]} meshes      petals, cores, contact, pool, glints
   * @property {THREE.InstancedBufferGeometry[]} geos
   * @property {Float32Array} bx bloom x
   * @property {Float32Array} bz bloom z
   * @property {Float32Array} bh bloom height
   * @property {Float32Array} shatter shatter time per bloom (-1 intact)
   * @property {Int32Array} petalStart first petal instance per bloom (length nb + 1)
   * @property {THREE.InstancedBufferAttribute} petalShatter
   * @property {THREE.InstancedBufferAttribute} coreShatter
   * @property {THREE.InstancedBufferAttribute} glintShatter
   * @property {THREE.ShaderMaterial} petalMat
   * @property {THREE.ShaderMaterial} coreMat
   * @property {THREE.ShaderMaterial} poolMat
   */

  /** @type {FieldRuntime[]} */
  const fields = fieldDefs.map((def) => /** @type {any} */ ({ def, charge: 1, built: false, meshes: [], geos: [] }));

  /** Set the drawn instance counts of a built field to the current budget. */
  function applyBudget(f) {
    const nb = Math.min(perField, f.bx.length);
    const [pg, cg, dg, plg, gg] = f.geos;
    pg.instanceCount = f.petalStart[nb];
    cg.instanceCount = nb;
    dg.instanceCount = nb;
    plg.instanceCount = nb;
    gg.instanceCount = nb * GLINTS;
  }

  /** Build the meshes of one field at the Ultra budget; draw counts follow the preset. */
  function buildField(f) {
    const def = f.def;
    const blooms = layoutField(def, BUDGET.ultra);
    const nb = blooms.length;
    const rnd = mulberry32(def.seed ^ 0x77aa);
    /** @type {ReturnType<typeof bloomPetals>[]} */
    const petalsOf = blooms.map((b) => bloomPetals(b, rnd));
    let np = 0;
    for (const p of petalsOf) np += p.length;
    const pBase = new Float32Array(np * 4);
    const pShape = new Float32Array(np * 4);
    const pWidth = new Float32Array(np);
    const pShatter = new Float32Array(np).fill(-1);
    const cBase = new Float32Array(nb * 4);
    const cShape = new Float32Array(nb * 4);
    const cShatter = new Float32Array(nb).fill(-1);
    const gBase = new Float32Array(nb * GLINTS * 4);
    const gShatter = new Float32Array(nb * GLINTS).fill(-1);
    const bx = new Float32Array(nb);
    const bz = new Float32Array(nb);
    const bh = new Float32Array(nb);
    const petalStart = new Int32Array(nb + 1);
    let k = 0;
    for (let i = 0; i < nb; i++) {
      const b = blooms[i];
      const y = world.heightAt(b.x, b.z) - 0.04;
      bx[i] = b.x;
      bz[i] = b.z;
      bh[i] = y;
      petalStart[i] = k;
      const litter = b.kind === KIND.litter;
      cBase.set([b.x, y, b.z, 0], i * 4);
      cShape.set([litter ? 0 : 0.6 + b.h * 0.6, 0, 0, 0], i * 4);
      for (const p of petalsOf[i]) {
        const py = litter ? y + 0.025 : y;
        pBase.set([b.x + p.ox, py, b.z + p.oz, p.yaw], k * 4);
        pShape.set([p.scale, p.lean, p.twist, rnd() * 6.283], k * 4);
        pWidth[k] = p.width;
        k++;
      }
      for (let g = 0; g < GLINTS; g++) {
        const a = rnd() * Math.PI * 2;
        const rr = litter ? 0.15 * rnd() : b.h * 0.35 * rnd();
        const gy = litter ? y + 0.06 : y + b.h * (0.25 + 0.65 * rnd());
        gBase.set([b.x + Math.cos(a) * rr, gy, b.z + Math.sin(a) * rr, 1 + rnd() * 97], (i * GLINTS + g) * 4);
      }
    }
    petalStart[nb] = k;
    const sphere = new THREE.Sphere(new THREE.Vector3(def.x, world.heightAt(def.x, def.z), def.z), def.r + 12);

    const pg = new THREE.InstancedBufferGeometry();
    pg.index = petalGeo.index;
    pg.setAttribute('position', petalGeo.getAttribute('position'));
    pg.setAttribute('normal', petalGeo.getAttribute('normal'));
    pg.setAttribute('uv', petalGeo.getAttribute('uv'));
    pg.setAttribute('iBase', new THREE.InstancedBufferAttribute(pBase, 4));
    pg.setAttribute('iShape', new THREE.InstancedBufferAttribute(pShape, 4));
    pg.setAttribute('iWidth', new THREE.InstancedBufferAttribute(pWidth, 1));
    const petalShatter = new THREE.InstancedBufferAttribute(pShatter, 1).setUsage(THREE.DynamicDrawUsage);
    pg.setAttribute('iShatter', petalShatter);

    const coreBase = new THREE.InstancedBufferAttribute(cBase, 4);
    const coreShape = new THREE.InstancedBufferAttribute(cShape, 4);
    const coreShatter = new THREE.InstancedBufferAttribute(cShatter, 1).setUsage(THREE.DynamicDrawUsage);
    const perBloom = (src) => {
      const g = new THREE.InstancedBufferGeometry();
      g.index = src.index;
      g.setAttribute('position', src.getAttribute('position'));
      if (src.getAttribute('normal')) g.setAttribute('normal', src.getAttribute('normal'));
      g.setAttribute('iBase', coreBase);
      g.setAttribute('iShape', coreShape);
      g.setAttribute('iShatter', coreShatter);
      return g;
    };
    const cg = perBloom(coreGeo);
    const dg = perBloom(quadGeo);
    const plg = perBloom(quadGeo);

    const gg = new THREE.InstancedBufferGeometry();
    gg.index = quadGeo.index;
    gg.setAttribute('position', quadGeo.getAttribute('position'));
    gg.setAttribute('iG', new THREE.InstancedBufferAttribute(gBase, 4));
    const glintShatter = new THREE.InstancedBufferAttribute(gShatter, 1).setUsage(THREE.DynamicDrawUsage);
    gg.setAttribute('iShatter', glintShatter);
    for (const g of [pg, cg, dg, plg, gg]) g.boundingSphere = sphere;

    const petalMat = glassMaterial('sandwake-glassbloom', PETAL_VERT, PETAL_FRAG, true);
    const coreMat = glassMaterial('sandwake-glassbloom-core', CORE_VERT, CORE_FRAG, false);
    const poolMat = new THREE.ShaderMaterial({
      name: 'sandwake-glassbloom-pool',
      uniforms: { uTime: shared.uTime, uNight: shared.uNight, uSize: { value: 2.2 }, uGlow: { value: 1 } },
      vertexShader: DECAL_VERT,
      fragmentShader: POOL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    const petals = new THREE.Mesh(pg, petalMat);
    petals.name = 'glassbloom-petals';
    petals.castShadow = true;
    petals.customDepthMaterial = petalDepth;
    const cores = new THREE.Mesh(cg, coreMat);
    cores.name = 'glassbloom-cores';
    const contact = new THREE.Mesh(dg, contactMat);
    contact.name = 'glassbloom-contact';
    contact.renderOrder = -1;
    const pool = new THREE.Mesh(plg, poolMat);
    pool.name = 'glassbloom-pool';
    pool.renderOrder = -1;
    const glints = new THREE.Mesh(gg, glintMat);
    glints.name = 'glassbloom-glints';
    glints.renderOrder = 6;
    const meshes = [petals, cores, contact, pool, glints];
    scene.add(...meshes);
    Object.assign(f, {
      built: true, meshes, geos: [pg, cg, dg, plg, gg], bx, bz, bh, shatter: cShatter, petalStart,
      petalShatter, coreShatter, glintShatter, petalMat, coreMat, poolMat,
    });
    applyBudget(f);
  }

  /** Public field list for the map and minimap. */
  const publicFields = fields.map((f) => ({ x: f.def.x, z: f.def.z, r: f.def.r, region: f.def.region, charge: 1 }));

  let now = 0;
  let finaleAt = -1;
  const offComplete = events.on('game:complete', () => {
    finaleAt = now;
  });
  const offQuality = events.on('quality:change', () => {
    perField = BUDGET[presetOf()] ?? BUDGET.medium;
    for (const f of fields) if (f.built) applyBudget(f);
  });

  const shardPos = { x: 0, y: 0, z: 0 };
  const shardVel = { x: 0, y: 0, z: 0 };

  /** Mark bloom `i` of field `f` as shattered (or regrown) at time `t0`. */
  function setShatter(f, i, t0) {
    f.shatter[i] = t0;
    for (let p = f.petalStart[i]; p < f.petalStart[i + 1]; p++) f.petalShatter.array[p] = t0;
    for (let g = 0; g < GLINTS; g++) f.glintShatter.array[i * GLINTS + g] = t0;
  }

  function markDirty(f) {
    f.petalShatter.needsUpdate = true;
    f.coreShatter.needsUpdate = true;
    f.glintShatter.needsUpdate = true;
  }

  /** Shatter every intact bloom of field `f` within SHATTER_RADIUS of (x, z). */
  function shatterNear(f, x, z, vx, vz) {
    let changed = false;
    const r2 = SHATTER_RADIUS * SHATTER_RADIUS;
    for (let i = 0; i < f.bx.length; i++) {
      if (f.shatter[i] >= 0 && now - f.shatter[i] < RECHARGE_TIME) continue;
      const dx = f.bx[i] - x;
      const dz = f.bz[i] - z;
      if (dx * dx + dz * dz > r2) continue;
      setShatter(f, i, now);
      changed = true;
      if ((i & 3) === 0 && i < perField) {
        shardPos.x = f.bx[i];
        shardPos.y = f.bh[i] + 0.4;
        shardPos.z = f.bz[i];
        shardVel.x = vx;
        shardVel.y = 0;
        shardVel.z = vz;
        const ps = ctx.systems.particles;
        if (ps && !shardReady) {
          ps.register('glass-shard', SHARD);
          shardReady = true;
        }
        ps?.emit('glass-shard', shardPos, shardVel);
      }
    }
    if (changed) markDirty(f);
  }

  /** Reset every shattered bloom so it is fully grown back after the last REGROW_TIME. */
  function regrowAll(f) {
    let changed = false;
    for (let i = 0; i < f.bx.length; i++) {
      if (f.shatter[i] < 0) continue;
      setShatter(f, i, Math.min(f.shatter[i], now - (RECHARGE_TIME - REGROW_TIME)));
      changed = true;
    }
    if (changed) markDirty(f);
  }

  const sunCol = new THREE.Color();
  return {
    fields: publicFields,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      const st = ctx.state;
      const e = world.sunDir.y;
      const night = 1 - Math.min(1, Math.max(0, (e + 0.12) / 0.14));
      shared.uTime.value = t;
      shared.uNight.value = night;
      shared.uSunDir.value.copy(world.sunDir);
      if (night > 0.5) shared.uSunDir.value.set(-0.32, 0.18, -0.93).normalize();
      sunCol.copy(world.sunColor);
      shared.uSunColor.value.copy(sunCol);
      glintMat.uniforms.uFogDensity.value = scene.fog && 'density' in scene.fog ? scene.fog.density : 0;
      glintMat.uniforms.uStorm.value = Math.min(1, world.storm || 0);
      const hemi = ctx.systems.world?.sky?.hemi;
      if (hemi) {
        shared.uSkyColor.value.copy(hemi.color).multiplyScalar(hemi.intensity);
        shared.uGroundColor.value.copy(hemi.groundColor).multiplyScalar(hemi.intensity);
      }
      shared.uHorizon.value.copy(world.fogColor);
      shared.uWind.value.copy(world.wind.dir).multiplyScalar(world.wind.strength);
      shared.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      shared.uViewportH.value = ctx.renderer ? ctx.renderer.getDrawingBufferSize(drawSize).y : 900;
      if (st.mode === 'foot') shared.uPlayer.value.copy(st.player.position);
      else shared.uPlayer.value.set(1e6, 0, 1e6);

      const flareAge = finaleAt >= 0 ? t - finaleAt - FINALE_FLARE_DELAY : -1;
      const flare = flareAge >= 0 && flareAge < FINALE_FLARE_TIME ? 1 + 2 * (1 - flareAge / FINALE_FLARE_TIME) : 1;
      const worm = st.worm;
      const riding = st.mode === 'riding' && worm.present;
      const cam = camera.position;

      // Lazy construction: at most one field per frame, nearest first.
      let next = null;
      let nextD2 = BUILD_DISTANCE * BUILD_DISTANCE;
      for (const f of fields) {
        if (f.built) continue;
        const d2 = (f.def.x - cam.x) ** 2 + (f.def.z - cam.z) ** 2;
        if (d2 < nextD2) {
          nextD2 = d2;
          next = f;
        }
      }
      if (next) buildField(next);

      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        if (flareAge >= 0 && flareAge < dt + 1e-6) {
          f.charge = 1;
          if (f.built) regrowAll(f);
        }
        f.charge = stepCharge(f.charge, dt);
        publicFields[i].charge = f.charge;
        const pickable = riding && inPickupRange(f.def, worm.position.x, worm.position.z);
        if (pickable && f.charge >= 1) {
          f.charge = 0;
          events.emit('bloom:collect', { amount: BLOOM_AMOUNT });
        }
        if (!f.built) continue;
        const glow = f.charge * flare;
        f.petalMat.uniforms.uGlow.value = glow;
        f.coreMat.uniforms.uGlow.value = glow;
        f.poolMat.uniforms.uGlow.value = glow;
        const dx = f.def.x - cam.x;
        const dz = f.def.z - cam.z;
        const vis = dx * dx + dz * dz < DRAW_DISTANCE * DRAW_DISTANCE;
        for (const m of f.meshes) m.visible = vis;
        if (!pickable) continue;
        const sp = worm.speed || 0;
        shatterNear(f, worm.position.x, worm.position.z, -Math.sin(worm.heading) * sp, -Math.cos(worm.heading) * sp);
      }
    },
    dispose() {
      offComplete();
      offQuality();
      for (const f of fields) {
        if (!f.built) continue;
        scene.remove(...f.meshes);
        for (const g of f.geos) g.dispose();
        f.petalMat.dispose();
        f.coreMat.dispose();
        f.poolMat.dispose();
      }
      petalGeo.dispose();
      coreGeo.dispose();
      quadGeo.dispose();
      petalDepth.dispose();
      contactMat.dispose();
      glintMat.dispose();
    },
  };
}
