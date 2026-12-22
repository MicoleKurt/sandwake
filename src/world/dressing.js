/**
 * Regional set dressing: the colossal skeleton arcs of The Ribs, weathered ruins, cairn lines,
 * wrecked sand-sledge caravans and the Tharn Hollow oasis (palms, reeds, dark water).
 *
 * Layout is pure and deterministic from the world seed and the placement rules (exported
 * `plan*` functions and `computeDressingLayout`, testable in Node). Building happens
 * time-sliced in `update()` (a few ms per frame) so startup never stalls: procedural
 * textures first, then the layout, then the meshes.
 *
 * Rendering: every prop material is a `MeshStandardMaterial` patched with
 * `onBeforeCompile`, so it keeps the shared height fog, shadows and tone mapping. Detail
 * (bone pitting, fibres and cracks; stone grain; wood grain; bark rings) comes from
 * procedural albedo and normal textures; macro weathering (bleached tops, sand dusting and
 * drifts against the base, contact darkening) from the shader. Repeated pieces are
 * instanced and culled per instance by distance; skeletons are merged per skeleton with two
 * LODs. Palms, reeds, cloth and rags sway with `ctx.world.wind` in the vertex shader (and in
 * their shadow depth material). The water is a cheap custom shader: baked depth, two
 * ripple layers, Fresnel sky reflection, sun glint, a soft shoreline and, on Medium and
 * above near the oasis, a low-resolution planar reflection of the palms and reeds only.
 *
 * Public system API: `landmarks`, `obstaclesNear(x, z, r, out)`, `layout`, `ready`.
 * With `?debug=1`: `ctx.debug.dressing = { finish(), frame(kind, index, opts), layout }`.
 * @module world/dressing
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, hash2i } from '../core/rng.js';
import { FIRST_BEACON, REGION_INDEX, WATER_LEVEL, PREVAILING_WIND, sampleTerrain } from './heightfield.js';
import { fogUniforms } from './sky.js';
import { OASIS_WATER_PARS } from './props/oasisLook.js';
import { planStructures, routesOf, legsOf, routeDistance, RULES } from './structures/plan.js';
import { createStructures } from './structures/index.js';
import { createFrame } from './structures/debugFrame.js';
import { LAYER } from './structures/masonGen.js';

// ---------------------------------------------------------------------------------------
// Conventions (spec WP2 0.1)

const CONV = Object.freeze({
  /** RNG layer ids, one per landmark kind. */
  LAYER_RIBS: 11,
  LAYER_RUINS: 12,
  LAYER_CAIRNS: 13,
  LAYER_WRECKS: 14,
  LAYER_OASIS: 15,
  /** Three.js layer carrying objects drawn into the water reflection. */
  REFLECT_LAYER: 1,
  /** Chart half size used for searches (metres). */
  SEARCH_HALF: 5500,
});

/**
 * Per-quality budgets (spec WP2 12). Every palm is drawn (and collides) on every preset;
 * far palms switch to a light LOD instead of disappearing. Reeds thin out on lower presets.
 */
export const BUDGET = {
  low: { reeds: 30, ribsLod0: 450, palmLod: 90, ruinLod: 90, reflection: true, reflSize: 384, frondShadows: false, sliceMs: 4 },
  medium: { reeds: 50, ribsLod0: 600, palmLod: 140, ruinLod: 120, reflection: true, reflSize: 512, frondShadows: true, sliceMs: 4 },
  high: { reeds: 70, ribsLod0: 800, palmLod: 220, ruinLod: 160, reflection: true, reflSize: 768, frondShadows: true, sliceMs: 5 },
  ultra: { reeds: 80, ribsLod0: 1100, palmLod: 320, ruinLod: 220, reflection: true, reflSize: 1024, frondShadows: true, sliceMs: 6 },
};

/** Cull distances (metres) per kind. */
const CULL = { skeleton: 7000, ruin: 2200, ruinDebris: 600, cairn: 1300, wreck: 1800, palm: 2600, reed: 450, water: 3500, reflection: 900 };

/** Player radius: every collider is registered in the grid with this margin (spec WP2 3.5). */
const PLAYER_R = 0.35;

/**
 * Sand albedo (linear RGB) as the terrain shader computes it (sandMaterial.js: the mid tone
 * of its light and deep sand, red in Emberfall, salt crust on the pans), so drifts, mounds
 * and dust on props match the ground under the same light.
 */
const SAND_LIN = { base: [0.69, 0.44, 0.23], red: [0.62, 0.22, 0.08], salt: [0.86, 0.85, 0.82] };

/**
 * Terrain sand albedo at (x, z), linear RGB.
 * @param {(x: number, z: number) => {red: number, salt: number}} sample terrain sampler
 * @param {number} x @param {number} z
 * @param {{r: number, g: number, b: number}} out
 */
export function sandAlbedoAt(sample, x, z, out) {
  const s = sample(x, z);
  const red = Math.min(1, Math.max(0, s.red)) * 0.9;
  const salt = Math.min(1, Math.max(0, s.salt));
  const B = SAND_LIN.base;
  const R = SAND_LIN.red;
  const S = SAND_LIN.salt;
  out.r = (B[0] + (R[0] - B[0]) * red) * (1 - salt) + S[0] * salt;
  out.g = (B[1] + (R[1] - B[1]) * red) * (1 - salt) + S[1] * salt;
  out.b = (B[2] + (R[2] - B[2]) * red) * (1 - salt) + S[2] * salt;
  return out;
}

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------------------
// Pure helpers

/**
 * Spec hash: seed, two integers and a layer id to a 32-bit seed.
 * @param {number} seed
 * @param {number} a
 * @param {number} b
 * @param {number} layer
 * @returns {number}
 */
export function hash32(seed, a, b, layer) {
  let h = (seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(layer | 0, 0xc2b2ae3d)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function hash3(x, y, z, seed) {
  return hash2i(x, hash2i(y, z, seed), seed ^ 0x51ed27) / 4294967296;
}

/** Smooth 3D value noise in [-1, 1]. Pure, allocation-free. */
function vnoise3(x, y, z, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fy = y - iy;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash3(ix, iy, iz, seed);
  const b = hash3(ix + 1, iy, iz, seed);
  const c = hash3(ix, iy + 1, iz, seed);
  const d = hash3(ix + 1, iy + 1, iz, seed);
  const e = hash3(ix, iy, iz + 1, seed);
  const f = hash3(ix + 1, iy, iz + 1, seed);
  const g = hash3(ix, iy + 1, iz + 1, seed);
  const h = hash3(ix + 1, iy + 1, iz + 1, seed);
  const x0 = a + (b - a) * fx;
  const x1 = c + (d - c) * fx;
  const x2 = e + (f - e) * fx;
  const x3 = g + (h - g) * fx;
  const y0 = x0 + (x1 - x0) * fy;
  const y1 = x2 + (x3 - x2) * fy;
  return (y0 + (y1 - y0) * fz) * 2 - 1;
}

function fbm3(x, y, z, oct, seed) {
  let s = 0;
  let a = 0.5;
  let n = 0;
  for (let o = 0; o < oct; o++) {
    s += a * vnoise3(x, y, z, seed + o * 1013);
    n += a;
    x *= 2.03;
    y *= 2.03;
    z *= 2.03;
    a *= 0.5;
  }
  return s / n;
}

/** Run a generator to completion and return its value. @template T @param {Generator<any, T>} gen @returns {T} */
function drain(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

/** True when (x, z) is within `d` of any of the {x, z, r} discs. */
function nearAny(list, x, z, d) {
  for (const o of list) {
    const dx = x - o.x;
    const dz = z - o.z;
    const rr = d + (o.r ?? 0);
    if (dx * dx + dz * dz < rr * rr) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------
// Pure layout: The Ribs

/**
 * Point on a rib's centre curve at parameter t (0 = buried foot, 1 = tip), world space.
 * The rib rises from 6 m below the sand at lateral offset `L`, bulges out, then curls in
 * over the nave to stop `gap/2` short of the centre line; it sweeps toward the tail and may
 * lean along the spine.
 * @param {RibSpec} rib
 * @param {number} t
 * @param {{x: number, y: number, z: number}} out
 * @returns {{x: number, y: number, z: number}}
 */
export function ribPoint(rib, t, out) {
  const u = 1 - t;
  const b0 = u * u * u;
  const b1 = 3 * u * u * t;
  const b2 = 3 * u * t * t;
  const b3 = t * t * t;
  const y0 = rib.footY - 6;
  const lat = b0 * rib.L + b1 * rib.L * 1.12 + b2 * rib.L * 0.55 + b3 * rib.gap * 0.5;
  const y = b0 * y0 + b1 * (rib.spineY + 0.5 * rib.H) + b2 * (rib.spineY + 1.08 * rib.H) + b3 * (rib.spineY + 0.95 * rib.H);
  const along = rib.sweep * Math.pow(t, 1.5) + rib.lean * (y - y0);
  out.x = rib.ox + rib.dx * along - rib.dz * rib.side * lat;
  out.z = rib.oz + rib.dz * along + rib.dx * rib.side * lat;
  out.y = y;
  return out;
}

/**
 * @typedef {Object} RibSpec
 * @property {number} ox  spine point x
 * @property {number} oz  spine point z
 * @property {number} dx  spine direction x
 * @property {number} dz  spine direction z
 * @property {number} side  -1 or 1
 * @property {number} L   lateral foot offset, metres
 * @property {number} gap tip gap over the nave, metres
 * @property {number} H   height above the spine ground, metres
 * @property {number} footY  ground height at the foot
 * @property {number} spineY ground height at the spine point
 * @property {number} sweep  tip offset along the spine, metres
 * @property {number} lean   lean (tan of the angle) along the spine
 * @property {number} broken 0 = whole, else the curve parameter where it snapped
 * @property {number} fallYaw direction the broken piece lies in (radians)
 * @property {number} seed
 */

/**
 * Centre line of the fallen remainder of a broken rib: it lies flat outside the nave,
 * pointing along `fallYaw`, a third buried. Points carry the section half-width `r` and
 * half-thickness `rt`.
 * @param {RibSpec} rib
 * @param {DressingWorld} world
 * @returns {Array<{x: number, y: number, z: number, r: number, rt: number, t: number}>}
 */
export function fallenRibPath(rib, world) {
  const p = { x: 0, y: 0, z: 0 };
  ribPoint(rib, 0.05, p);
  const len = (1 - rib.broken) * rib.H * 1.4;
  const ca = Math.cos(rib.fallYaw);
  const sa = Math.sin(rib.fallYaw);
  const n = Math.max(8, Math.round(len / 3));
  const sec = [0, 0];
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = p.x + ca * (6 + len * t) - sa * Math.sin(Math.PI * t) * len * 0.15;
    const z = p.z + sa * (6 + len * t) + ca * Math.sin(Math.PI * t) * len * 0.15;
    ribSection(rib.broken + t * (1 - rib.broken), sec);
    const taper = i === n ? 0.35 : 1;
    out.push({ x, y: world.heightAt(x, z) - 0.3 * sec[1], z, r: sec[0] * taper, rt: sec[1] * taper, t });
  }
  return out;
}

/**
 * Plan the skeletons of The Ribs: 4 spines at least 900 m apart where the Ribs weight is
 * over 0.6 on sand.
 * @param {DressingWorld} world
 * @param {number} seed
 * @param {Array<{x: number, z: number, r: number}>} avoid discs to keep clear
 */
export function* planSkeletons(world, seed, avoid) {
  const rng = mulberry32(hash32(seed, 1, 0, CONV.LAYER_RIBS));
  const RI = REGION_INDEX.ribs;
  const ribsW = (x, z) => world.regionAt(x, z).weights[RI];
  const out = [];
  for (let attempt = 0; attempt < 3000 && out.length < 4; attempt++) {
    const cx = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const cz = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const yaw = rng() * TAU;
    const count = 9 + Math.floor(rng() * 5);
    const length = 260 + rng() * 160;
    const spacing = Math.min(40, Math.max(28, length / (count - 1)));
    const len = spacing * (count - 1);
    if (attempt % 40 === 0) yield;
    if (ribsW(cx, cz) <= 0.6) continue;
    if (out.some((s) => Math.hypot(s.x - cx, s.z - cz) < 900)) continue;
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    let ok = true;
    for (let k = 0; k <= 8 && ok; k++) {
      const s = (k / 8 - 0.5) * (len + 30);
      const x = cx + dx * s;
      const z = cz + dz * s;
      if (ribsW(x, z) <= 0.6 || world.surfaceAt(x, z) !== 'sand') ok = false;
      else if (nearAny(avoid, x, z, 120)) ok = false;
      for (const side of [-1, 1]) {
        const fx = x - dz * side * 62;
        const fz = z + dx * side * 62;
        if (world.surfaceAt(fx, fz) === 'water' || nearAny(avoid, fx, fz, 60)) ok = false;
      }
    }
    if (!ok) continue;
    const skel = { kind: 'skeleton', x: cx, z: cz, yaw, length: len, seed: hash32(seed, out.length, attempt, CONV.LAYER_RIBS), ribs: [], vertebrae: [] };
    const hMax = 50 + rng() * 22;
    for (let i = 0; i < count; i++) {
      const s = (i - (count - 1) / 2) * spacing;
      const ox = cx + dx * s;
      const oz = cz + dz * s;
      const spineY = world.heightAt(ox, oz);
      const env = Math.sin((Math.PI * (i + 0.5)) / count);
      const H = 38 + (hMax - 38) * env;
      const pairL = 45 + rng() * 20;
      const gap = 10 + rng() * 15;
      for (const side of [-1, 1]) {
        const L = pairL + (rng() - 0.5) * 4;
        const fx = ox - dz * side * L;
        const fz = oz + dx * side * L;
        const broken = rng() < 0.25 ? 0.4 + rng() * 0.3 : 0;
        const leanDeg = rng() < 0.15 ? (8 + rng() * 7) * (rng() < 0.5 ? -1 : 1) : (rng() - 0.5) * 3;
        skel.ribs.push({
          ox,
          oz,
          dx,
          dz,
          side,
          L,
          gap,
          H,
          footY: world.heightAt(fx, fz),
          spineY,
          sweep: -(0.1 + rng() * 0.06) * H,
          lean: Math.tan((leanDeg * Math.PI) / 180),
          broken,
          fallYaw: yaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2) + (rng() - 0.5) * 1.2,
          seed: hash32(skel.seed, i, side, 3),
        });
        const rib = skel.ribs[skel.ribs.length - 1];
        if (rib.broken) rib.fallenPath = fallenRibPath(rib, world);
      }
    }
    for (let s = -len / 2 - 14; s <= len / 2 + 28; s += 14) {
      const x = cx + dx * s;
      const z = cz + dz * s;
      const size = 7 + rng() * 2;
      const g = world.heightAt(x, z);
      skel.vertebrae.push({ x, z, y: g - 0.3 * size, size, yaw: yaw + (rng() - 0.5) * 0.25, roll: (rng() - 0.5) * 0.3, seed: hash32(skel.seed, Math.round(s), 7, 5) });
    }
    out.push(skel);
    yield;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Pure layout: ruins

/** Ruin piece types. */
export const PIECE = Object.freeze({ DRUM: 0, CAPITAL: 1, BLOCK: 2, VOUSSOIR: 3 });

const DRUM_H = 0.55;
/**
 * Rib section semi-axes (metres) at the foot (0) and the tip (1): a flattened blade, broad
 * along the spine (RA, 9.2 m wide at the foot, 3 m at the tip) and thin across (RB).
 */
const RIB_RA0 = 4.6;
const RIB_RA1 = 1.5;
const RIB_RB0 = 1.8;
const RIB_RB1 = 0.8;

/** Rib section semi-axes at curve parameter t (thick lower third, then a long taper). */
function ribSection(t, out) {
  const k = smoothstep(0.22, 1.0, t);
  out[0] = RIB_RA0 + (RIB_RA1 - RIB_RA0) * Math.pow(k, 0.85);
  out[1] = RIB_RB0 + (RIB_RB1 - RIB_RB0) * Math.pow(k, 0.7);
  return out;
}
const BLOCK_L = 1.1;
const BLOCK_H = 0.55;

/** Local bounding boxes [minX, minY, minZ, maxX, maxY, maxZ] per piece type (origin as built). */
const PIECE_BOX = [
  [-0.47, 0, -0.47, 0.47, DRUM_H, 0.47],
  [-0.675, 0, -0.675, 0.675, 0.66, 0.675],
  [-BLOCK_L / 2, -BLOCK_H / 2, -BLOCK_H / 2, BLOCK_L / 2, BLOCK_H / 2, BLOCK_H / 2],
  [-0.475, -0.3, -0.275, 0.475, 0.3, 0.275],
];

const _pe = { m: new THREE.Matrix4(), e: new THREE.Euler(), v: new THREE.Vector3() };

/**
 * Vertical extent of a piece's rotated bounding box, relative to its origin. Rotation as
 * built: Euler (x, y, z) in 'YXZ' order.
 * @param {number} t piece type
 * @returns {{min: number, max: number}}
 */
export function pieceExtentY(t, x, y, z, out) {
  const b = PIECE_BOX[t];
  _pe.m.makeRotationFromEuler(_pe.e.set(x, y, z, 'YXZ'));
  out.min = Infinity;
  out.max = -Infinity;
  for (let k = 0; k < 8; k++) {
    _pe.v.set(k & 1 ? b[3] : b[0], k & 2 ? b[4] : b[1], k & 4 ? b[5] : b[2]).applyMatrix4(_pe.m);
    out.min = Math.min(out.min, _pe.v.y);
    out.max = Math.max(out.max, _pe.v.y);
  }
  return out;
}

/**
 * Plan 5 ruin sites, each within about 300 m of a region border on flat ground
 * (`ny > 0.95` across the footprint), with colonnades, pier-and-arch spans, wall stubs and
 * scattered pieces.
 * @param {DressingWorld} world
 * @param {number} seed
 * @param {Array<{x: number, z: number, r: number}>} avoid
 */
export function* planRuins(world, seed, avoid) {
  const rng = mulberry32(hash32(seed, 2, 0, CONV.LAYER_RUINS));
  const sites = [];
  const n = { x: 0, y: 0, z: 0 };
  const windYaw = Math.atan2(PREVAILING_WIND.z, PREVAILING_WIND.x);
  for (let attempt = 0; attempt < 4000 && sites.length < 5; attempt++) {
    if (attempt % 10 === 0) yield;
    const x = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const z = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const yaw = rng() * TAU;
    const reg = world.regionAt(x, z);
    if (reg.weights[reg.index] > 0.9) continue;
    if (nearAny(avoid, x, z, 0) || sites.some((s) => Math.hypot(s.x - x, s.z - z) < 1500)) continue;
    let ok = true;
    let hMin = Infinity;
    let hMax = -Infinity;
    for (let k = 0; k < 13 && ok; k++) {
      const a = (k / 12) * TAU;
      const r = k === 0 ? 0 : k % 2 ? 24 : 12;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      const surf = world.surfaceAt(px, pz);
      if (surf === 'water' || surf === 'salt') ok = false;
      if (world.normalAt(px, pz, n).y <= 0.95) ok = false;
      const h = world.heightAt(px, pz);
      hMin = Math.min(hMin, h);
      hMax = Math.max(hMax, h);
    }
    if (!ok || hMax - hMin > 2.5) continue;
    sites.push(buildRuinSite(world, x, z, yaw, windYaw, hash32(seed, sites.length, attempt, CONV.LAYER_RUINS)));
    yield;
  }
  return sites;
}

function buildRuinSite(world, cx, cz, yaw, windYaw, seed) {
  const rng = mulberry32(seed);
  const pieces = [];
  const colliders = [];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  /** Local (a along, b across) to world. */
  const wx = (a, b) => cx + cy * a - sy * b;
  const wz = (a, b) => cz + sy * a + cy * b;
  const add = (t, v, x, y, z, ry, rx, rz, s, ground) => pieces.push({ t, v, x, y, z, yaw: ry, pitch: rx, roll: rz, s, ground: ground ?? world.heightAt(x, z) });
  const wd = { x: Math.cos(windYaw), z: Math.sin(windYaw) };

  /**
   * A fallen piece lying downwind of (x, z), buried 35-65% of its height measured from its
   * lowest point after rotation. Drums lie on their side, capitals on their side or upside
   * down, blocks and voussoirs tumbled.
   */
  const fallen = (t, x, z, maxD) => {
    const d = 2 + rng() * maxD;
    const side = (rng() - 0.5) * maxD * 0.8;
    const fx = x + wd.x * d - wd.z * side;
    const fz = z + wd.z * d + wd.x * side;
    const g = world.heightAt(fx, fz);
    const bury = 0.35 + rng() * 0.3;
    const yaw = rng() * TAU;
    let v;
    let pitch;
    let roll;
    if (t === PIECE.DRUM) {
      v = rng() < 0.5 ? 0 : 1;
      pitch = (rng() - 0.5) * 0.3;
      roll = Math.PI / 2 + (rng() - 0.5) * 0.4;
    } else if (t === PIECE.CAPITAL) {
      v = 0;
      const upside = rng() < 0.35;
      pitch = (rng() - 0.5) * 0.2;
      roll = upside ? Math.PI + (rng() - 0.5) * 0.2 : (rng() < 0.5 ? -1 : 1) * (Math.PI / 2 + (rng() - 0.5) * 0.35);
    } else {
      v = Math.floor(rng() * 3) % (t === PIECE.VOUSSOIR ? 2 : 3);
      pitch = (rng() - 0.5) * 0.6;
      roll = (rng() - 0.5) * 0.6;
    }
    const ext = pieceExtentY(t, pitch, -yaw, roll, { min: 0, max: 0 });
    add(t, v, fx, g - ext.min - bury * (ext.max - ext.min), fz, yaw, pitch, roll, 1, g);
    pieces[pieces.length - 1].fallen = true;
    pieces[pieces.length - 1].bury = bury;
  };

  // Colonnade: 2 rows on a 4.2 m grid, 40% missing.
  const cols = 3 + Math.floor(rng() * 5);
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < cols; c++) {
      const a = (c - (cols - 1) / 2) * 4.2;
      const b = r * 4.2 - 2.1 - 6;
      const x = wx(a, b);
      const z = wz(a, b);
      if (rng() < 0.4) {
        if (rng() < 0.6) for (let k = 0; k < 2 + Math.floor(rng() * 3); k++) fallen(PIECE.DRUM, x, z, 9);
        continue;
      }
      const g = world.heightAt(x, z);
      const drums = 3 + Math.floor(rng() * 6);
      const tiltA = rng() * TAU;
      const tilt = 0.012 + rng() * 0.05; // 1 to 4 degrees: enough to see
      let y = g - 0.18;
      for (let k = 0; k < drums; k++) {
        const hk = y - g + DRUM_H / 2;
        const ox = Math.cos(tiltA) * tilt * hk + (rng() - 0.5) * 0.03;
        const oz = Math.sin(tiltA) * tilt * hk + (rng() - 0.5) * 0.03;
        add(PIECE.DRUM, k % 2, x + ox, y, z + oz, rng() * TAU, Math.sin(tiltA) * tilt + (rng() - 0.5) * 0.01, -Math.cos(tiltA) * tilt + (rng() - 0.5) * 0.01, 1, g);
        y += DRUM_H;
      }
      if (drums >= 5 && rng() < 0.6) add(PIECE.CAPITAL, 0, x + Math.cos(tiltA) * tilt * (y - g), y, z + Math.sin(tiltA) * tilt * (y - g), yaw + (rng() - 0.5) * 0.15, 0, 0, 1, g);
      else if (rng() < 0.5) fallen(PIECE.CAPITAL, x, z, 6);
      colliders.push({ x, z, r: 0.5, h: drums * DRUM_H });
    }
  }

  // Arcade: 2 or 3 pier-and-arch spans, half of the arches fallen.
  const spans = 2 + Math.floor(rng() * 2);
  const pierGap = 5.2;
  const bArc = 6 + rng() * 2;
  const pierH = 6 + Math.floor(rng() * 3);
  const pierTop = [];
  for (let p = 0; p <= spans; p++) {
    const a = (p - spans / 2) * pierGap;
    const x = wx(a, bArc);
    const z = wz(a, bArc);
    const g = world.heightAt(x, z);
    const courses = p === spans && rng() < 0.5 ? 2 + Math.floor(rng() * 3) : pierH;
    for (let k = 0; k < courses; k++) {
      const y = g - 0.15 + k * BLOCK_H + BLOCK_H / 2;
      const alt = k % 2 === 0;
      for (const o of [-0.275, 0.275]) {
        // Two blocks side by side per course, turned 90 degrees on alternate courses.
        const la = alt ? o : 0;
        const lb = alt ? 0 : o;
        add(PIECE.BLOCK, (k + p) % 3, wx(a + la, bArc + lb), y, wz(a + la, bArc + lb), yaw + (alt ? Math.PI / 2 : 0) + (rng() - 0.5) * 0.04, 0, 0, 1, g);
      }
    }
    colliders.push({ x, z, r: 0.8, h: courses * BLOCK_H });
    pierTop.push({ top: g - 0.15 + courses * BLOCK_H, full: courses === pierH, a });
  }
  // Arches spring from each pier's own top course. A broken arch keeps at most three
  // springer stones (two) on the standing side, backed by haunch masonry over the pier; nothing is
  // kept over a short (ruined) pier.
  const rMid = (pierGap - BLOCK_L) / 2 + 0.3;
  const backed = new Set();
  for (let p = 0; p < spans; p++) {
    const ac = (p + 0.5 - spans / 2) * pierGap;
    const L = pierTop[p];
    const R = pierTop[p + 1];
    let keepSide = rng() < 0.5 ? -1 : rng() < 0.5 ? 1 : 0;
    if (!R.full && keepSide >= 0) keepSide = L.full ? -1 : 2;
    if (!L.full && keepSide <= 0) keepSide = R.full ? 1 : 2;
    for (let i = 0; i < 9; i++) {
      const th = (Math.PI * (i + 0.5)) / 9;
      // cos(th) > 0 is the side of pier p + 1.
      const standing = keepSide === 0 || (keepSide === -1 && i > 6) || (keepSide === 1 && i < 2);
      const la = ac + Math.cos(th) * rMid;
      if (!standing) {
        fallen(PIECE.VOUSSOIR, wx(la, bArc), wz(la, bArc), 7);
        continue;
      }
      const w = (1 + Math.cos(th)) / 2;
      const yv = L.top + (R.top - L.top) * w + Math.sin(th) * rMid;
      add(PIECE.VOUSSOIR, i % 2, wx(la, bArc), yv, wz(la, bArc), yaw, 0, th - Math.PI / 2, 1, world.heightAt(wx(la, bArc), wz(la, bArc)));
    }
    if (keepSide === -1 || keepSide === 1) {
      const pier = keepSide === -1 ? L : R;
      const key = (keepSide === -1 ? p : p + 1) * 2 + (keepSide === -1 ? 0 : 1);
      if (backed.has(key)) continue;
      backed.add(key);
      const dir = keepSide === -1 ? 1 : -1;
      for (let c = 0; c < 3; c++) {
        const y = pier.top + (c + 0.5) * BLOCK_H;
        const ext = Math.sqrt(Math.max(0, (rMid + 0.3) ** 2 - (y - pier.top) ** 2));
        // Turned across the wall (0.55 m along the arcade), stepping in over the haunch.
        const d = Math.min(Math.abs(pier.a - ac) + 0.275, ext + 0.3);
        const la = ac - dir * d;
        const g = world.heightAt(wx(la, bArc), wz(la, bArc));
        add(PIECE.BLOCK, (c + p) % 3, wx(la, bArc), y, wz(la, bArc), yaw + Math.PI / 2 + (rng() - 0.5) * 0.05, 0, 0, 1, g);
      }
    }
  }

  // Wall stubs with ragged tops.
  const walls = 1 + Math.floor(rng() * 2);
  for (let w = 0; w < walls; w++) {
    const wa0 = (rng() - 0.5) * 8 + (w ? 10 : -12);
    const wb0 = -14 + rng() * 4 + w * 2;
    const wyaw = yaw + (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.06;
    const n = 6 + Math.floor(rng() * 6);
    const ca = Math.cos(wyaw - yaw);
    const sa = Math.sin(wyaw - yaw);
    for (let i = 0; i < n; i++) {
      const height = 1 + Math.floor(rng() * 4 * Math.sin((Math.PI * (i + 0.5)) / n) + rng());
      for (let k = 0; k < height; k++) {
        const off = (i + (k % 2) * 0.5) * BLOCK_L;
        const la = wa0 + ca * off;
        const lb = wb0 + sa * off;
        const x = wx(la, lb);
        const z = wz(la, lb);
        const g = world.heightAt(x, z);
        add(PIECE.BLOCK, (i + k) % 3, x, g - 0.2 + k * BLOCK_H + BLOCK_H / 2, z, wyaw + (rng() - 0.5) * 0.05, 0, 0, 1, g);
      }
      if (rng() < 0.35) fallen(PIECE.BLOCK, wx(wa0 + ca * i * BLOCK_L, wb0 + sa * i * BLOCK_L), wz(wa0 + ca * i * BLOCK_L, wb0 + sa * i * BLOCK_L), 6);
    }
    // A row of circles along the wall, one per 1.1 m.
    const len = (n + 0.5) * BLOCK_L;
    for (let s = -0.25 * BLOCK_L; s <= len - 0.5 * BLOCK_L + 1e-6; s += 1.1) {
      colliders.push({ x: wx(wa0 + ca * s, wb0 + sa * s), z: wz(wa0 + ca * s, wb0 + sa * s), r: 0.45, h: 1.2 });
    }
  }

  // Loose drums and blocks downwind across the site.
  const loose = 8 + Math.floor(rng() * 9);
  for (let i = 0; i < loose; i++) fallen(rng() < 0.45 ? PIECE.DRUM : PIECE.BLOCK, wx((rng() - 0.5) * 20, (rng() - 0.5) * 16), wz((rng() - 0.5) * 20, (rng() - 0.5) * 16), 12);

  return { kind: 'ruin', x: cx, z: cz, yaw, r: 26, seed, pieces, colliders };
}

// ---------------------------------------------------------------------------------------
// Pure layout: cairns

/** Highest non-water point within `radius` of (x, z) (dune crest or rock). */
function snapToCrest(world, x, z, radius) {
  let bx = x;
  let bz = z;
  let bh = world.surfaceAt(x, z) === 'water' ? -Infinity : world.heightAt(x, z);
  for (let ri = 1; ri <= 4; ri++) {
    const r = (radius * ri) / 4;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * TAU + ri * 0.4;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (world.surfaceAt(px, pz) === 'water') continue;
      const h = world.heightAt(px, pz);
      if (h > bh) {
        bh = h;
        bx = px;
        bz = pz;
      }
    }
  }
  return { x: bx, z: bz, y: bh };
}

function makeCairn(world, x, z, y, seed) {
  const rng = mulberry32(seed);
  // Flat slabs (thickness 25-35% of width), each seated 10-15% into the one below; the
  // bottom slab sits 0.1 m into the sand.
  const total = 1.2 + rng() * 0.8;
  const count = Math.max(5, Math.min(9, Math.round(total / 0.19)));
  const raw = [];
  let stack = -0.1;
  for (let i = 0; i < count; i++) {
    const w = 1.05 - (0.62 * i) / (count - 1) + (rng() - 0.5) * 0.08;
    const h = w * (0.25 + rng() * 0.1);
    const sink = i ? 0.1 + rng() * 0.05 : 0;
    raw.push({ w, h, sink });
    stack += h * (1 - sink);
  }
  const s = total / stack;
  const stones = [];
  let yy = y - 0.1 * s;
  for (let i = 0; i < count; i++) {
    const { w, h, sink } = raw[i];
    const W = w * Math.min(1.15, Math.max(0.85, s));
    const H = h * s;
    yy -= H * sink;
    stones.push({ x: x + (rng() - 0.5) * 0.16 * W, z: z + (rng() - 0.5) * 0.16 * W, y: yy + H * 0.5, w: W, h: H, yaw: rng() * TAU, tilt: (rng() - 0.5) * 0.08, variant: Math.floor(rng() * 3) });
    yy += H;
  }
  const under = stones[count - 2];
  return { kind: 'cairn', x, z, y, height: yy - y, seed, stones, rag: { x: under.x, y: under.y + under.h * 0.3, z: under.z, yaw: rng() * TAU, r: under.w * 0.42 } };
}

/**
 * Plan cairns: a line every 350 m (+/- 60) from First Camp toward the first beacon, and a
 * ring of three 120 m out from every beacon, each snapped to the local crest.
 * @param {DressingWorld} world
 * @param {number} seed
 * @param {Array<{x: number, z: number}>} beacons
 * @param {{x: number, z: number}} camp
 */
export function* planCairns(world, seed, beacons, camp) {
  const rng = mulberry32(hash32(seed, 3, 0, CONV.LAYER_CAIRNS));
  const out = [];
  if (!beacons.length) return out;
  let first = beacons.find((b) => b.id === FIRST_BEACON);
  if (!first) for (const b of beacons) if (!first || Math.hypot(b.x - camp.x, b.z - camp.z) < Math.hypot(first.x - camp.x, first.z - camp.z)) first = b;
  const dist = Math.hypot(first.x - camp.x, first.z - camp.z);
  const ux = (first.x - camp.x) / dist;
  const uz = (first.z - camp.z) / dist;
  for (let d = 350 + (rng() - 0.5) * 120; d < dist - 200; d += 350 + (rng() - 0.5) * 120) {
    const s = snapToCrest(world, camp.x + ux * d, camp.z + uz * d, 40);
    out.push(makeCairn(world, s.x, s.z, s.y, hash32(seed, out.length, 0, CONV.LAYER_CAIRNS)));
    yield;
  }
  for (let bi = 0; bi < beacons.length; bi++) {
    const b = beacons[bi];
    const a0 = rng() * TAU;
    for (let k = 0; k < 3; k++) {
      const a = a0 + (k * TAU) / 3;
      const s = snapToCrest(world, b.x + Math.cos(a) * 120, b.z + Math.sin(a) * 120, 15);
      out.push(makeCairn(world, s.x, s.z, s.y, hash32(seed, out.length, bi + 1, CONV.LAYER_CAIRNS)));
    }
    yield;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Pure layout: caravan wrecks

const WRECK_REGIONS = new Set(['erg', 'ribs', 'emberfall', 'narrows']);

/**
 * Plan 6 caravan wrecks on sand, at least 500 m from rock and 900 m from each other, each a
 * line of 1 to 3 sledges.
 * @param {DressingWorld} world
 * @param {number} seed
 * @param {Array<{x: number, z: number, r: number}>} avoid
 */
export function* planWrecks(world, seed, avoid) {
  const rng = mulberry32(hash32(seed, 4, 0, CONV.LAYER_WRECKS));
  const out = [];
  const n = { x: 0, y: 0, z: 0 };
  for (let attempt = 0; attempt < 3000 && out.length < 6; attempt++) {
    const x = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const z = (rng() * 2 - 1) * CONV.SEARCH_HALF;
    const yaw = rng() * TAU;
    if (attempt % 30 === 0) yield;
    if (!WRECK_REGIONS.has(world.regionAt(x, z).id)) continue;
    if (world.surfaceAt(x, z) !== 'sand' || world.normalAt(x, z, n).y < 0.9) continue;
    if (nearAny(avoid, x, z, 0) || out.some((w) => Math.hypot(w.x - x, w.z - z) < 900)) continue;
    yield;
    if (world.rockDistance(x, z) < 500) continue;
    const wseed = hash32(seed, out.length, attempt, CONV.LAYER_WRECKS);
    const r2 = mulberry32(wseed);
    const count = 1 + Math.floor(r2() * 3);
    const sledges = [];
    for (let i = 0; i < count; i++) {
      const along = (i - (count - 1) / 2) * (9 + r2() * 2);
      const side = (r2() - 0.5) * 3;
      const sx = x + Math.cos(yaw) * along - Math.sin(yaw) * side;
      const sz = z + Math.sin(yaw) * along + Math.cos(yaw) * side;
      const syaw = yaw + (r2() - 0.5) * 0.6;
      // Follow the slope along the runners, then lean 10-25 degrees about them.
      const hF = world.heightAt(sx + Math.cos(syaw) * 3.5, sz + Math.sin(syaw) * 3.5);
      const hB = world.heightAt(sx - Math.cos(syaw) * 3.5, sz - Math.sin(syaw) * 3.5);
      const ground = world.heightAt(sx, sz);
      sledges.push({
        x: sx,
        z: sz,
        ground: Math.min(ground, (hF + hB) / 2),
        yaw: syaw,
        roll: (((10 + r2() * 15) * Math.PI) / 180) * (r2() < 0.5 ? -1 : 1),
        pitch: Math.atan2(hF - hB, 7) + (r2() - 0.5) * 0.12,
        bury: 0.4 + r2() * 0.2,
        seed: hash32(wseed, i, 1, CONV.LAYER_WRECKS),
      });
    }
    out.push({ kind: 'wreck', x, z, yaw, r: 12, seed: wseed, sledges });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Pure layout: the oasis

/**
 * Plan the Tharn Hollow oasis: water extent and level, a baked depth grid, palm clumps
 * within 25 m of the shore and reed clusters at the waterline.
 * @param {DressingWorld} world
 * @param {number} seed
 * @param {number} level water surface height
 * @returns {Generator<any, null | OasisPlan>}
 */
export function* planOasis(world, seed, level) {
  const TI = REGION_INDEX.tharn;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const C = 48;
  for (let x = -CONV.SEARCH_HALF - 500; x <= CONV.SEARCH_HALF + 500; x += C) {
    for (let z = -CONV.SEARCH_HALF - 500; z <= CONV.SEARCH_HALF + 500; z += C) {
      if (world.regionAt(x, z).weights[TI] <= 0.3) continue;
      if (world.heightAt(x, z) >= level) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    yield;
  }
  if (minX === Infinity) return null;
  const margin = 40 + C;
  minX -= margin;
  maxX += margin;
  minZ -= margin;
  maxZ += margin;
  const N = 128;
  const depth = new Float32Array(N * N);
  const w = maxX - minX;
  const d = maxZ - minZ;
  for (let j = 0; j < N; j++) {
    const z = maxZ - ((j + 0.5) / N) * d;
    for (let i = 0; i < N; i++) depth[j * N + i] = level - world.heightAt(minX + ((i + 0.5) / N) * w, z);
    if (j % 8 === 7) yield;
  }
  /** Bilinear depth lookup (level - ground) from the grid. */
  const depthAt = (x, z) => {
    const fi = Math.min(N - 1.001, Math.max(0, ((x - minX) / w) * N - 0.5));
    const fj = Math.min(N - 1.001, Math.max(0, ((maxZ - z) / d) * N - 0.5));
    const i = Math.floor(fi);
    const jj = Math.floor(fj);
    const tx = fi - i;
    const tz = fj - jj;
    const a = depth[jj * N + i] + (depth[jj * N + i + 1] - depth[jj * N + i]) * tx;
    const b = depth[(jj + 1) * N + i] + (depth[(jj + 1) * N + i + 1] - depth[(jj + 1) * N + i]) * tx;
    return a + (b - a) * tz;
  };
  const nearWater = (x, z, r) => {
    for (let ri = 1; ri <= 4; ri++) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * TAU;
        if (depthAt(x + Math.cos(a) * r * (ri / 4), z + Math.sin(a) * r * (ri / 4)) > 0.05) return true;
      }
    }
    return false;
  };

  const rng = mulberry32(hash32(seed, 5, 0, CONV.LAYER_OASIS));
  const palms = [];
  const clumps = [];
  for (let attempt = 0; attempt < 6000 && palms.length < 70; attempt++) {
    if (attempt % 50 === 0) yield;
    const x = minX + rng() * w;
    const z = minZ + rng() * d;
    const above = -depthAt(x, z);
    if (above < 0.4 || above > 4) continue;
    if (!nearWater(x, z, 25)) continue;
    if (clumps.some((c) => Math.hypot(c.x - x, c.z - z) < 22)) continue;
    clumps.push({ x, z });
    // v2-props review 2 (P1): clumps of 1-9 round a dominant palm, with juveniles; lone palms.
    const n = rng() < 0.2 ? 1 : 2 + Math.floor(rng() * rng() * 8);
    for (let k = 0, tries = 0; k < n && tries < 40 && palms.length < 70; tries++) {
      const a = rng() * TAU;
      const r = k === 0 ? 0 : 2 + rng() * 6;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      const ab = -depthAt(px, pz);
      if (ab < 0.3 || ab > 5 || !nearWater(px, pz, 23)) continue;
      if (palms.some((p) => Math.hypot(p.x - px, p.z - pz) < 2.6)) continue;
      palms.push({
        x: px,
        z: pz,
        y: world.heightAt(px, pz),
        variant: Math.floor(rng() * 3),
        // (v2-props P1: the first of a clump is its tallest; a third of the rest are young
        // palms, half height; each its own height-to-crown ratio, so no two clumps match)
        ...((juv) => ({
          scale: k === 0 ? 1.05 + rng() * 0.25 : juv ? 0.45 + rng() * 0.25 : 0.75 + rng() * 0.35,
          stretch: juv ? 0.75 + rng() * 0.2 : 0.8 + rng() * 0.45,
          lean: (juv ? 6 + rng() * 14 : 1 + rng() * (k === 0 ? 5 : 13)) * (Math.PI / 180),
        }))(k > 0 && rng() < 0.33),
        yaw: rng() * TAU,
        leanYaw: Math.atan2(z - pz, x - px) + Math.PI + (rng() - 0.5) * 1.5,
      });
      k++;
    }
    yield;
  }
  const reeds = [];
  for (let attempt = 0; attempt < 8000 && reeds.length < 80; attempt++) {
    if (attempt % 50 === 0) yield;
    const x = minX + rng() * w;
    const z = minZ + rng() * d;
    const dep = depthAt(x, z);
    if (dep < -0.3 || dep > 0.25) continue;
    if (reeds.some((r) => Math.hypot(r.x - x, r.z - z) < 7)) continue;
    reeds.push({ x, z, y: world.heightAt(x, z), yaw: rng() * TAU, scale: 0.8 + rng() * 0.45, variant: Math.floor(rng() * 2) });
  }
  return { kind: 'oasis', level, minX, maxX, minZ, maxZ, N, depth, palms, reeds, x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, r: Math.max(w, d) / 2 };
}

/**
 * @typedef {Object} OasisPlan
 * @property {number} level
 * @property {number} minX
 * @property {number} maxX
 * @property {number} minZ
 * @property {number} maxZ
 * @property {number} N   depth grid resolution
 * @property {Float32Array} depth  level - ground, row j from north (maxZ) to south
 * @property {Array<{x: number, y: number, z: number, variant: number, scale: number, stretch: number, yaw: number, leanYaw: number, lean: number}>} palms
 * @property {Array<{x: number, y: number, z: number, yaw: number, scale: number, variant: number}>} reeds
 */

/**
 * @typedef {Object} DressingWorld
 * @property {(x: number, z: number) => number} heightAt
 * @property {(x: number, z: number, out: {x: number, y: number, z: number}) => {x: number, y: number, z: number}} normalAt
 * @property {(x: number, z: number) => string} surfaceAt
 * @property {(x: number, z: number) => number} rockDistance
 * @property {(x: number, z: number) => {id: string, index: number, weights: ArrayLike<number>}} regionAt
 */

/**
 * The whole dressing layout as a generator (yields often so callers can time-slice).
 * @param {DressingWorld} world
 * @param {{ seed: number, beacons: Array<{x: number, z: number}>, camp?: {x: number, z: number}, waterLevel?: number }} opts
 */
export function* layoutGenerator(world, opts) {
  const camp = opts.camp ?? { x: 0, z: 0 };
  const avoid = [{ x: camp.x, z: camp.z, r: 450 }, ...opts.beacons.map((b) => ({ x: b.x, z: b.z, r: 160 }))];
  const skeletons = yield* planSkeletons(world, opts.seed, avoid);
  const avoid2 = [...avoid, ...skeletons.map((s) => ({ x: s.x, z: s.z, r: s.length / 2 + 120 }))];
  const ruins = yield* planRuins(world, opts.seed, avoid2);
  const cairns = yield* planCairns(world, opts.seed, opts.beacons, camp);
  const avoid3 = [...avoid2, ...ruins.map((r) => ({ x: r.x, z: r.z, r: 300 }))];
  const wrecks = yield* planWrecks(world, opts.seed, avoid3);
  const oasis = yield* planOasis(world, opts.seed, opts.waterLevel ?? WATER_LEVEL);
  // The buildings come last and keep clear of everything above.
  const layout = { skeletons, ruins, cairns, wrecks, oasis, structures: [] };
  layout.structures = yield* planStructures(world, { seed: opts.seed, beacons: opts.beacons, camp, avoid: landmarksOf(layout) });
  return layout;
}

/**
 * Compute the full dressing layout synchronously (pure; tests and tools).
 * @param {DressingWorld} world
 * @param {{ seed: number, beacons: Array<{x: number, z: number}>, camp?: {x: number, z: number}, waterLevel?: number }} opts
 */
export function computeDressingLayout(world, opts) {
  return drain(layoutGenerator(world, opts));
}

/**
 * Landmark records for the map and other systems: `{type, x, z, r, yaw, seed}`.
 * @param {ReturnType<typeof computeDressingLayout>} layout
 */
export function landmarksOf(layout) {
  const out = [];
  // `symbol` is the map glyph name from spec WP2 9 (ribs, ruin, wreck, cairn, palms).
  for (const s of layout.skeletons) out.push({ type: 'skeleton', symbol: 'ribs', x: s.x, z: s.z, r: s.length / 2 + 60, yaw: s.yaw, seed: s.seed });
  for (const r of layout.ruins) out.push({ type: 'ruin', symbol: 'ruin', x: r.x, z: r.z, r: r.r, yaw: r.yaw, seed: r.seed });
  for (const c of layout.cairns) out.push({ type: 'cairn', symbol: 'cairn', x: c.x, z: c.z, r: 1, yaw: 0, seed: c.seed });
  for (const w of layout.wrecks) out.push({ type: 'wreck', symbol: 'wreck', x: w.x, z: w.z, r: w.r, yaw: w.yaw, seed: w.seed });
  for (const s of layout.structures ?? []) {
    // Lone walls and towers reserve their ground but get no mark on the map.
    const mark = s.kind === 'town' ? { type: 'dwelling', symbol: 'dwelling' } : s.kind === 'station' ? { type: 'well', symbol: 'well' } : { type: 'lonework' };
    out.push({ ...mark, x: s.x, z: s.z, r: s.r, yaw: s.yaw, seed: s.seed });
  }
  if (layout.oasis) out.push({ type: 'oasis', symbol: 'palms', x: layout.oasis.x, z: layout.oasis.z, r: layout.oasis.r, yaw: 0, seed: 0 });
  return out;
}

/**
 * Circle colliders `{x, z, r}` for every solid landmark piece (rib feet, vertebrae,
 * columns, piers, walls, cairns, sledges, palm trunks).
 * @param {ReturnType<typeof computeDressingLayout>} layout
 */
export function collidersOf(layout) {
  const out = [];
  const p = { x: 0, y: 0, z: 0 };
  for (const s of layout.skeletons) {
    for (const rib of s.ribs) {
      // The blade is broad along the spine: three circles across the foot.
      const t0 = ribSandT(rib);
      ribPoint(rib, t0, p);
      for (const o of [-3.3, 0, 3.3]) out.push({ x: p.x + rib.dx * o, z: p.z + rib.dz * o, r: 2.3, h: OBSTACLE_TALL });
      // The fallen remainder of a broken rib: a circle every 2 m.
      if (rib.fallenPath) {
        const fp = rib.fallenPath;
        let next = 0;
        let arc = 0;
        for (let i = 0; i < fp.length - 1; i++) {
          const a = fp[i];
          const b = fp[i + 1];
          const seg = Math.hypot(b.x - a.x, b.z - a.z);
          while (next <= arc + seg) {
            const f = seg > 0 ? (next - arc) / seg : 0;
            out.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, r: Math.max(0.6, a.r + (b.r - a.r) * f), h: 1.5 });
            next += 2;
          }
          arc += seg;
        }
      }
    }
    for (const v of s.vertebrae) out.push({ x: v.x, z: v.z, r: 1.9, h: vertebraHeight(v) });
  }
  for (const r of layout.ruins) out.push(...r.colliders);
  for (const c of layout.cairns) out.push({ x: c.x, z: c.z, r: 0.55, h: c.height });
  for (const w of layout.wrecks) {
    for (const s of w.sledges) {
      const cx = Math.cos(s.yaw);
      const cz = Math.sin(s.yaw);
      for (const o of [-2.4, 0, 2.4]) out.push({ x: s.x + cx * o, z: s.z + cz * o, r: 1.2, h: 2 });
    }
  }
  if (layout.oasis) for (const p2 of layout.oasis.palms) out.push({ x: p2.x, z: p2.z, r: 0.3, h: 9 });
  return out;
}

/**
 * Keep-out discs of the column ruins for the Waker. A ruin that a route to a beacon, or the
 * ride from one beacon to the next, would run through gets none: there the Waker passes between the columns as it always did.
 */
export function ruinDiscs(layout, beacons, camp = { x: 0, z: 0 }) {
  const routes = [...routesOf(camp, beacons), ...legsOf(camp, beacons)];
  return layout.ruins.filter((r) => routes.every((q) => routeDistance(q, r.x, r.z) >= RUIN_KEEP + RULES.corridor)).map((r) => ({ x: r.x, z: r.z, keep: RUIN_KEEP }));
}
const RUIN_KEEP = 34;

/** Height class of colliders that block even the Waker. */
const OBSTACLE_TALL = 40;

/** Curve parameter where a rib comes out of the sand. */
export function ribSandT(rib) {
  const p = { x: 0, y: 0, z: 0 };
  let t = 0;
  for (; t <= 0.5; t += 0.005) {
    ribPoint(rib, t, p);
    if (p.y >= rib.footY) break;
  }
  return t;
}

/** Height of a vertebra's spinous process above the sand (deterministic from its seed). */
export function vertebraHeight(v) {
  return 4 + (hash2i(v.seed, 1, 0x5e7) / 4294967296) * 4;
}

// ---------------------------------------------------------------------------------------
// Procedural textures (generators fill preallocated DataTextures in slices)

/** Tileable 2D noise on an integer period. */
function makeTileNoise(seed) {
  const h = (ix, iy, px, py) => hash2i(((ix % px) + px) % px, ((iy % py) + py) % py, seed) / 4294967296;
  const value = (x, y, px, py) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let fx = x - ix;
    let fy = y - iy;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const a = h(ix, iy, px, py);
    const b = h(ix + 1, iy, px, py);
    const c = h(ix, iy + 1, px, py);
    const d = h(ix + 1, iy + 1, px, py);
    return (a + (b - a) * fx + (c - a + (a - b + d - c) * fx) * fy) * 2 - 1;
  };
  const fbm = (x, y, px, py, oct) => {
    let s = 0;
    let a = 0.5;
    let n = 0;
    for (let o = 0; o < oct; o++) {
      s += a * value(x, y, px, py);
      n += a;
      x *= 2;
      y *= 2;
      px *= 2;
      py *= 2;
      a *= 0.5;
    }
    return s / n;
  };
  const W = { f1: 0, f2: 0, id: 0 };
  const worley = (x, y, px, py) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let f1 = 9;
    let f2 = 9;
    let id = 0;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = ix + i;
        const cy = iy + j;
        const hx = h(cx, cy, px, py);
        const hy = h(cx + 7919, cy + 104729, px, py);
        const dx = cx + hx - x;
        const dy = cy + hy - y;
        const dd = Math.sqrt(dx * dx + dy * dy);
        if (dd < f1) {
          f2 = f1;
          f1 = dd;
          id = h(cx + 31, cy + 57, px, py);
        } else if (dd < f2) f2 = dd;
      }
    }
    W.f1 = f1;
    W.f2 = f2;
    W.id = id;
    return W;
  };
  return { value, fbm, worley };
}

/**
 * Fill an RGBA8 normal map from a height array (wrapping), strength = slope scale.
 */
function* heightToNormal(height, S, data, strength) {
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const l = height[y * S + ((x - 1 + S) % S)];
      const r = height[y * S + ((x + 1) % S)];
      const d = height[((y - 1 + S) % S) * S + x];
      const u = height[((y + 1) % S) * S + x];
      let nx = (l - r) * strength;
      let ny = (d - u) * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      nx *= inv;
      ny *= inv;
      const i = (y * S + x) * 4;
      data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
    if (y % 32 === 31) yield;
  }
}

/** Bone: fibres stretched 12:1 along u, cellular pitting, pores, cracks and stains (coloured). */
function* genBone(S, albedo, normal) {
  const T = makeTileNoise(0xb0e5);
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const fy = y / S;
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      // Long fibrous grooves along the bone axis (u = x).
      const groove = 1 - Math.abs(T.fbm(fx * 3, fy * 36, 3, 36, 3));
      const fib = T.fbm(fx * 6, fy * 72, 6, 72, 2);
      // Exfoliation: the weathered outer layer has flaked off in patches with crisp rims.
      const flakeN = T.fbm(fx * 4 + 0.13 * T.fbm(fx * 16, fy * 16, 16, 16, 2), fy * 5, 4, 5, 4);
      const flake = smoothstep(0.08, 0.13, flakeN);
      // Pitting in clusters, irregular through a warp.
      const wx = fx + 0.012 * T.fbm(fx * 24, fy * 24, 24, 24, 2);
      const wy = fy + 0.012 * T.fbm(fx * 24 + 9, fy * 24, 24, 24, 2);
      const w1 = T.worley(wx * 26, wy * 26, 26, 26);
      const pitMask = smoothstep(-0.05, 0.35, T.fbm(fx * 3 + 4, fy * 3, 3, 3, 3));
      const pitR = 0.18 + 0.3 * w1.id;
      const pit = (1 - smoothstep(pitR * 0.2, pitR, w1.f1)) * pitMask * pitMask * (w1.id > 0.72 ? 0.8 : 0);
      const w2 = T.worley(fx * 90, fy * 90, 90, 90);
      const pore = (1 - smoothstep(0.05, 0.3, w2.f1)) * (w2.id > 0.55 ? 0.7 : 0) * (0.4 + pitMask);
      // Cracks: long axial splits plus a few transverse breaks.
      const axial = (1 - smoothstep(0.0, 0.025, Math.abs(T.fbm(fx * 2 + 7, fy * 10, 2, 10, 3)))) * smoothstep(0.0, 0.3, T.fbm(fx * 3, fy * 2 + 5, 3, 2, 2));
      const w3 = T.worley(fx * 5, fy * 7, 5, 7);
      const trans = (1 - smoothstep(0.0, 0.03, w3.f2 - w3.f1)) * smoothstep(0.15, 0.45, T.fbm(fx * 4 + 2, fy * 4, 4, 4, 2));
      const crack = Math.max(axial, trans * 0.8);
      const lump = T.fbm(fx * 2, fy * 4, 2, 4, 3);
      // Relief lives in the height (normal map); albedo contrast stays under about 15%.
      H[y * S + x] = 0.5 + 0.05 * groove + 0.03 * fib + 0.16 * flake + 0.12 * lump - 0.2 * pit - 0.05 * pore - 0.2 * crack;
      // Colour: bleached outer layer, slightly warmer inner layer, faint stains; pits and
      // cracks darken only a little (their depth comes from the lighting).
      let r = 0.84;
      let g = 0.79;
      let b = 0.69;
      const inner = 1 - flake;
      r += (0.8 - r) * inner * 0.3;
      g += (0.72 - g) * inner * 0.3;
      b += (0.59 - b) * inner * 0.3;
      const f = 0.96 + 0.03 * groove + 0.02 * fib + 0.03 * lump;
      r *= f;
      g *= f;
      b *= f;
      const stain = smoothstep(0.0, 0.55, T.fbm(fx * 2 + 3, fy * 3, 2, 3, 4)) * 0.2;
      r += (0.7 - r) * stain;
      g += (0.58 - g) * stain;
      b += (0.42 - b) * stain;
      const pd = Math.min(1, pit * 0.7 + pore * 0.3) * 0.12;
      r *= 1 - pd;
      g *= 1 - pd;
      b *= 1 - pd * 1.1;
      r *= 1 - 0.13 * crack;
      g *= 1 - 0.14 * crack;
      b *= 1 - 0.15 * crack;
      const i = (y * S + x) * 4;
      albedo[i] = Math.min(255, r * 255);
      albedo[i + 1] = Math.min(255, g * 255);
      albedo[i + 2] = Math.min(255, b * 255);
      albedo[i + 3] = 255;
    }
    if (y % 2 === 1) yield;
  }
  yield* heightToNormal(H, S, normal, 16);
}

/** Sandstone: grain, laminations, tafoni pits; albedo is a grey multiplier. */
function* genStone(S, albedo, normal) {
  const T = makeTileNoise(0x570e);
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const fy = y / S;
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      const grain = T.fbm(fx * 32, fy * 32, 32, 32, 3);
      const broad = T.fbm(fx * 4, fy * 4, 4, 4, 3);
      const lam = Math.sin((fy * 14 + 0.25 * T.fbm(fx * 3, fy * 3, 3, 3, 2)) * TAU);
      let w = T.worley(fx * 10, fy * 10, 10, 10);
      const pit = (1 - smoothstep(0.05, 0.4, w.f1)) * smoothstep(0.75, 0.95, w.id) * 0.7;
      w = T.worley(fx * 40, fy * 40, 40, 40);
      const pore = (1 - smoothstep(0.0, 0.25, w.f1)) * (w.id > 0.8 ? 0.6 : 0);
      w = T.worley(fx * 4, fy * 4, 4, 4);
      const crack = (1 - smoothstep(0.0, 0.035, w.f2 - w.f1)) * smoothstep(0.1, 0.5, T.fbm(fx * 3 + 5, fy * 3, 3, 3, 2));
      H[y * S + x] = 0.5 + 0.06 * grain + 0.18 * broad + 0.03 * lam - 0.45 * pit - 0.12 * pore - 0.3 * crack;
      const v = (0.9 + 0.06 * grain + 0.07 * broad + 0.03 * lam) * (1 - 0.22 * pit - 0.12 * pore - 0.4 * crack);
      const i = (y * S + x) * 4;
      albedo[i] = Math.min(255, v * 255);
      albedo[i + 1] = Math.min(255, v * 0.985 * 255);
      albedo[i + 2] = Math.min(255, v * 0.96 * 255);
      albedo[i + 3] = 255;
    }
    if (y % 3 === 2) yield;
  }
  yield* heightToNormal(H, S, normal, 7);
}

/** Weathered wood: grain along u, checks and splits; grey multiplier. */
function* genWood(S, albedo, normal) {
  const T = makeTileNoise(0x00d5);
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const fy = y / S;
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      const warp = T.fbm(fx * 2, fy * 8, 2, 8, 3);
      const ring = Math.sin((fy * 26 + warp * 1.6) * TAU);
      const fine = T.fbm(fx * 4, fy * 96, 4, 96, 2);
      const split = (1 - smoothstep(0.0, 0.08, Math.abs(T.fbm(fx * 1, fy * 20, 1, 20, 2)))) * smoothstep(0.0, 0.4, T.fbm(fx * 3, fy * 2, 3, 2, 2));
      H[y * S + x] = 0.5 + 0.08 * ring + 0.06 * fine - 0.4 * split;
      const v = (0.82 + 0.08 * ring + 0.07 * fine) * (1 - 0.6 * split);
      const i = (y * S + x) * 4;
      albedo[i] = Math.min(255, v * 255);
      albedo[i + 1] = Math.min(255, v * 0.97 * 255);
      albedo[i + 2] = Math.min(255, v * 0.93 * 255);
      albedo[i + 3] = 255;
    }
    if (y % 16 === 15) yield;
  }
  yield* heightToNormal(H, S, normal, 6);
}

/** Palm bark: leaf-base ring scars (4 per tile height) and crossing fibres; coloured. */
function* genBark(S, albedo, normal) {
  const T = makeTileNoise(0xba4c);
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const fy = y / S;
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      // Fibres and grooves run along the trunk (u = x); leaf-base scars are real geometry.
      const fib = T.fbm(fx * 3, fy * 64, 3, 64, 3);
      const groove = 1 - smoothstep(0.0, 0.07, Math.abs(T.fbm(fx * 2 + 5, fy * 18, 2, 18, 3)));
      const fine = T.fbm(fx * 8, fy * 128, 8, 128, 2);
      const blot = T.fbm(fx * 3, fy * 3, 3, 3, 3);
      const scar = smoothstep(0.55, 0.9, T.fbm(fx * 12 + 0.3 * T.fbm(fx * 4, fy * 6, 4, 6, 2), fy * 2, 12, 2, 2) * 0.5 + 0.5);
      H[y * S + x] = 0.5 + 0.12 * fib + 0.05 * fine - 0.35 * groove - 0.08 * scar;
      const v = (0.78 + 0.12 * fib + 0.06 * fine + 0.1 * blot) * (1 - 0.35 * groove) * (1 - 0.15 * scar);
      const grey = 0.25 + 0.3 * smoothstep(-0.2, 0.5, blot);
      const i = (y * S + x) * 4;
      albedo[i] = Math.min(255, v * (0.6 - 0.06 * grey) * 255);
      albedo[i + 1] = Math.min(255, v * (0.5 - 0.02 * grey) * 255);
      albedo[i + 2] = Math.min(255, v * (0.39 + 0.03 * grey) * 255);
      albedo[i + 3] = 255;
    }
    if (y % 16 === 15) yield;
  }
  yield* heightToNormal(H, S, normal, 7);
}

/** Water ripples: tileable isotropic height to normal. */
function* genRipple(S, normal) {
  const T = makeTileNoise(0x3a7e);
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      const fy = y / S;
      H[y * S + x] = T.fbm(fx * 6, fy * 6, 6, 6, 4) + 0.35 * Math.abs(T.fbm(fx * 12 + 3, fy * 12, 12, 12, 2));
    }
    if (y % 32 === 31) yield;
  }
  yield* heightToNormal(H, S, normal, 4);
}

/** Frond leaflets on a 2D canvas: rachis along x, 34 leaflet pairs angled to the tip. Luminance + alpha. */
function makeLeafTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  const rng = mulberry32(0x1eaf);
  g.clearRect(0, 0, c.width, c.height);
  const cy = 64;
  for (let k = 0; k < 46; k++) {
    const t = (k + 0.5) / 46;
    const x0 = 10 + t * 492;
    for (const side of [-1, 1]) {
      if (rng() < 0.06) continue;
      const len = (66 - 8 * t) * (0.9 + rng() * 0.2);
      const ang = (0.95 + 0.25 * t) * (0.92 + rng() * 0.16);
      const ex = x0 + Math.cos(ang) * len;
      const ey = cy + side * Math.sin(ang) * len;
      const wid = 7 - 2.5 * t;
      const l = 200 + Math.floor(rng() * 55);
      g.fillStyle = `rgb(${l},${l},${l})`;
      g.beginPath();
      g.moveTo(x0 - wid * 0.6, cy);
      g.quadraticCurveTo((x0 + ex) / 2 - side * 2, (cy + ey) / 2 + side * wid, ex, ey);
      g.quadraticCurveTo((x0 + ex) / 2 + wid, (cy + ey) / 2 - side * 1, x0 + wid * 0.6, cy);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(120,120,120,0.5)';
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(x0, cy);
      g.lineTo((x0 + ex) / 2, (cy + ey) / 2);
      g.stroke();
    }
  }
  g.fillStyle = 'rgb(150,140,110)';
  g.fillRect(0, cy - 2.5, 512, 5);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Canvas cloth: weave, stains and torn edges (alpha). */
function makeClothTexture() {
  const S = 128;
  const H2 = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = H2;
  const g = c.getContext('2d');
  const img = g.createImageData(S, H2);
  const T = makeTileNoise(0xc107);
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < S; x++) {
      const fx = x / S;
      const fy = y / H2;
      const weave = 0.94 + 0.06 * ((x + y) % 2);
      const stain = smoothstep(0.1, 0.6, T.fbm(fx * 3, fy * 6, 3, 6, 3));
      const v = (0.86 - 0.25 * stain + 0.04 * T.fbm(fx * 16, fy * 32, 16, 32, 2)) * weave;
      const torn = 0.06 + 0.1 * (T.fbm(fx * 8, 0.5, 8, 4, 2) * 0.5 + 0.5);
      const side = Math.min(fx, 1 - fx);
      const tornSide = 0.02 + 0.05 * (T.fbm(0.5, fy * 10, 4, 10, 2) * 0.5 + 0.5);
      const hole = T.worley(fx * 5, fy * 10, 5, 10);
      let a = fy > 1 - torn || side < tornSide || (hole.f1 < 0.18 && hole.id > 0.8) ? 0 : 255;
      if (fy < 0.015) a = 255;
      const i = (y * S + x) * 4;
      img.data[i] = v * 255;
      img.data[i + 1] = v * 0.95 * 255;
      img.data[i + 2] = v * 0.85 * 255;
      img.data[i + 3] = a;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function dataTexture(S, srgb, repeat) {
  const data = new Uint8Array(S * S * 4);
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.repeat.set(repeat, repeat);
  return t;
}

// ---------------------------------------------------------------------------------------
// Materials

/** Uniforms shared by every swaying / weathered material (same objects by reference). */
function createSharedUniforms() {
  return {
    uSwTime: { value: 0 },
    uSwWind: { value: new THREE.Vector3(1, 0, 0.4) },
    /** Angle subtended by one screen pixel (radians), for far-LOD inflation. */
    uPxAng: { value: 0.0013 },
  };
}

const GLSL_NOISE = /* glsl */ `
float swHash( vec3 p ) {
	p = fract( p * 0.3183099 + vec3( 0.71, 0.113, 0.419 ) );
	p *= 17.0;
	return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float swNoise( vec3 x ) {
	vec3 i = floor( x );
	vec3 f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( swHash( i ), swHash( i + vec3( 1, 0, 0 ) ), f.x ),
	                 mix( swHash( i + vec3( 0, 1, 0 ) ), swHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
	            mix( mix( swHash( i + vec3( 0, 0, 1 ) ), swHash( i + vec3( 1, 0, 1 ) ), f.x ),
	                 mix( swHash( i + vec3( 0, 1, 1 ) ), swHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

/**
 * World-space displacement applied after the instance transform. `SW_SWAY` selects:
 * 1 palm (trunk bend + frond flutter), 2 reed/grass, 3 cloth/rag flutter.
 * aSway = (bend weight, flutter weight, phase).
 */
const GLSL_SWAY = /* glsl */ `
#ifdef SW_SWAY
	{
		vec2 swIp = swWorld.xz;
		#ifdef USE_INSTANCING
			swIp = vec2( instanceMatrix[3][0], instanceMatrix[3][2] );
		#endif
		float swPh = dot( swIp, vec2( 0.173, 0.291 ) );
		vec2 swWd = uSwWind.xy;
		float swWs = uSwWind.z;
		float swT = uSwTime;
		float swGust = 0.65 + 0.35 * sin( swT * 0.41 + swPh * 0.7 ) * sin( swT * 0.23 + swPh );
		#if SW_SWAY == 1
			float swB = ( 0.06 + 0.32 * swWs ) * swGust * aSway.x * ( 0.75 + 0.25 * sin( swT * 1.3 + swPh ) );
			swWorld.xz += swWd * swB;
			float swF = ( 0.15 + 0.5 * swWs ) * aSway.y;
			float swW = sin( swT * 3.77 + swPh + aSway.z );
			swWorld.xz += swWd * swF * ( 0.55 + 0.45 * swW );
			swWorld.y += swF * 0.45 * sin( swT * 4.9 + swPh * 1.3 + aSway.z * 1.7 );
		#elif SW_SWAY == 2
			float swB = ( 0.12 + 0.35 * swWs ) * swGust * aSway.x;
			swWorld.xz += swWd * swB * ( 0.7 + 0.3 * sin( swT * 2.6 + swPh + aSway.z ) );
			swWorld.xz += vec2( -swWd.y, swWd.x ) * aSway.x * 0.05 * sin( swT * 3.3 + aSway.z * 2.0 );
		#else
			float swF = aSway.y * ( 0.1 + 0.45 * swWs ) * swGust;
			float swW = sin( swT * ( 5.0 + 6.0 * swWs ) - aSway.x * 7.0 + swPh + aSway.z );
			swWorld.xz += swWd * swF * ( 0.7 + 0.3 * swW );
			swWorld.xz += vec2( -swWd.y, swWd.x ) * swF * 0.35 * swW;
			swWorld.y += swF * 0.3 * swW - aSway.y * 0.12 * ( 1.0 - swWs );
		#endif
	}
#endif
`;

const PROJECT_VERTEX = /* glsl */ `
vec4 swWorld4 = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	swWorld4 = instanceMatrix * swWorld4;
#endif
swWorld4 = modelMatrix * swWorld4;
vec3 swWorld = swWorld4.xyz;
#ifdef SW_INFLATE
	// Far LOD: grow along the normal by a fraction of a pixel per side so thin members keep
	// a readable silhouette at any distance.
	swWorld += normalize( mat3( modelMatrix ) * objectNormal ) * distance( cameraPosition, swWorld ) * uPxAng * uInflate;
#endif
${GLSL_SWAY}
swWorld4.xyz = swWorld;
vec4 mvPosition = viewMatrix * swWorld4;
gl_Position = projectionMatrix * mvPosition;
#ifdef SW_MAIN
	vWPos = swWorld;
#endif
`;

const WORLDPOS_VERTEX = /* glsl */ `
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
	vec4 worldPosition = swWorld4;
#endif
`;

const VERTEX_HEAD = /* glsl */ `
uniform float uSwTime;
uniform vec3 uSwWind;
uniform float uPxAng;
uniform float uInflate;
#ifdef SW_SWAY
	attribute vec3 aSway;
#endif
#ifdef SW_MAIN
	attribute float aGround;
	attribute vec3 aSand;
	varying vec3 vWPos;
	varying vec3 vWNrm;
	varying float vGround;
	varying vec3 vSand;
#endif
`;

const NORMAL_VARYINGS = /* glsl */ `
#ifdef SW_MAIN
	vWNrm = objectNormal;
	#ifdef USE_INSTANCING
		vWNrm = mat3( instanceMatrix ) * vWNrm;
	#endif
	vWNrm = normalize( mat3( modelMatrix ) * vWNrm );
	vGround = aGround;
	vSand = aSand;
#endif
`;

/**
 * Weathering applied to diffuseColor (all kinds): macro tone variation, bleached up faces,
 * dark run-off streaks on sides, sand dusting on top faces and banked against the base,
 * contact darkening near the ground.
 */
const FRAGMENT_COLOR = /* glsl */ `
{
	vec3 swN = normalize( vWNrm );
	float swUp = clamp( swN.y, 0.0, 1.0 );
	float swSide = 1.0 - abs( swN.y );
	float swH = vWPos.y - vGround;
	float swM = swNoise( vWPos * 0.31 ) * 0.6 + swNoise( vWPos * 0.071 + 3.7 ) * 0.4;
	diffuseColor.rgb *= 0.86 + 0.28 * swM;
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * uBleach, smoothstep( 0.35, 0.95, swUp ) );
	float swStreak = smoothstep( 0.6, 0.85, swNoise( vec3( ( vWPos.x + vWPos.z ) * 1.7, vWPos.y * 0.08, 0.0 ) ) ) * swSide;
	diffuseColor.rgb *= 1.0 - uStreak * swStreak;
	// Shaded undersides and overhangs (kept darker than the horizon haze at distance).
	diffuseColor.rgb *= mix( 1.0, uUnder, smoothstep( 0.05, -0.85, swN.y ) );
	// Contact darkening first, then sand on top of it (the sand itself only mildly darkened).
	float swAoF = smoothstep( 0.0, uAoHeight, swH );
	diffuseColor.rgb *= mix( uContactAo, 1.0, swAoF );
	float swDust = smoothstep( 0.55, 0.92, swUp + ( swM - 0.5 ) * 0.5 ) * uDust;
	float swDrift = smoothstep( uDrift, 0.0, swH + ( swM - 0.5 ) * uDrift * 0.6 ) * step( -0.5, swN.y );
	float swSand = clamp( swDust + swDrift, 0.0, 1.0 );
	diffuseColor.rgb = mix( diffuseColor.rgb, vSand * mix( 0.85, 1.0, swAoF ), swSand * 0.85 );
	swSandAmt = swSand;
}
`;

/** Bone albedo: two texture scales mixed by a world-space mask, so the repeat never shows. */
const BONE_MAP_FRAGMENT = /* glsl */ `
#ifdef USE_MAP
{
	vec4 swA = texture2D( map, vMapUv );
	vec4 swB = texture2D( map, vMapUv * 0.37 + vec2( 0.31, 0.17 ) );
	float swMk = smoothstep( 0.3, 0.7, swNoise( vWPos * 0.045 ) * 0.7 + swNoise( vWPos * 0.17 + 5.1 ) * 0.3 );
	diffuseColor *= mix( swA, swB, swMk );
}
#endif
`;

/**
 * Patch a MeshStandardMaterial (and optionally its depth material) with the shared world
 * varyings, weathering and sway.
 * @param {THREE.Material} mat
 * @param {object} o
 * @param {Record<string, {value: any}>} o.shared shared uniforms
 * @param {number} [o.sway] SW_SWAY mode (1 palm, 2 reed, 3 cloth)
 * @param {boolean} [o.main] add the weathering (false for depth materials)
 * @param {{bleach?: number[], streak?: number, dust?: number, drift?: number, contactAo?: number, aoHeight?: number}} [o.weather]
 * @param {string} key program cache key
 */
function patchMaterial(mat, o, key) {
  const w = o.weather ?? {};
  const uniforms = {
    uBleach: { value: new THREE.Vector3(...(w.bleach ?? [1.08, 1.07, 1.04])) },
    uStreak: { value: w.streak ?? 0.25 },
    uDust: { value: w.dust ?? 0.35 },
    uDrift: { value: w.drift ?? 0.7 },
    uContactAo: { value: w.contactAo ?? 0.55 },
    uAoHeight: { value: w.aoHeight ?? 0.9 },
    uUnder: { value: w.under ?? 1 },
    uInflate: { value: o.inflate ?? 0 },
    uFogKeep: { value: o.fogKeep ?? 1 },
  };
  mat.defines = mat.defines ?? {};
  if (o.sway) mat.defines.SW_SWAY = o.sway;
  if (o.main) mat.defines.SW_MAIN = 1;
  if (o.inflate) mat.defines.SW_INFLATE = 1;
  mat.userData.swUniforms = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, o.shared, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <project_vertex>', PROJECT_VERTEX)
      .replace('#include <worldpos_vertex>', WORLDPOS_VERTEX);
    if (o.main) {
      shader.vertexShader = shader.vertexShader.replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>\n${NORMAL_VARYINGS}`);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uBleach; uniform float uStreak; uniform float uDust; uniform float uDrift; uniform float uContactAo; uniform float uAoHeight; uniform float uUnder; uniform float uFogKeep;
varying vec3 vWPos; varying vec3 vWNrm; varying float vGround; varying vec3 vSand;
${GLSL_NOISE}`,
        )
        .replace('#include <color_fragment>', `#include <color_fragment>\nfloat swSandAmt = 0.0;\n${FRAGMENT_COLOR}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.97, swSandAmt );')
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize( mix( normal, nonPerturbedNormal, swSandAmt * 0.8 ) );');
      if (o.boneMap) shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', BONE_MAP_FRAGMENT);
      if (o.fogKeep !== undefined) {
        // Landmark silhouettes keep part of their contrast through the haze.
        shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', 'vec3 swPreFog = gl_FragColor.rgb;\n#include <fog_fragment>\ngl_FragColor.rgb = mix( swPreFog, gl_FragColor.rgb, uFogKeep );');
      }
    }
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

/**
 * @param {object} tex textures
 * @param {object} shared shared uniforms
 */
function createMaterials(tex, shared) {
  const std = (params, o, key) => patchMaterial(new THREE.MeshStandardMaterial(params), { shared, main: true, ...o }, key);
  const depth = (params, sway, key) => patchMaterial(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, ...params }), { shared, sway }, key);
  const boneWeather = { bleach: [1.1, 1.09, 1.07], streak: 0.22, dust: 0.4, drift: 0.7, contactAo: 0.55, aoHeight: 1.6, under: 0.55 };
  const m = {
    bone: std(
      { color: 0xc6bba6, map: tex.boneA, normalMap: tex.boneN, normalScale: new THREE.Vector2(1.25, 1.25), roughness: 0.86, metalness: 0 },
      { weather: boneWeather, boneMap: true, fogKeep: 0.85 },
      'sw-bone',
    ),
    bale: std(
      { color: 0xa48a66, map: tex.cloth, normalMap: tex.woodN, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.96, metalness: 0 },
      { weather: { bleach: [1.08, 1.06, 1.03], streak: 0.05, dust: 0.5, drift: 0.35, contactAo: 0.6, aoHeight: 0.3 } },
      'sw-bale',
    ),
    boneFar: std(
      { color: 0xbcb19c, roughness: 0.9, metalness: 0 },
      { weather: { ...boneWeather, under: 0.45 }, inflate: 0.75, fogKeep: 0.8 },
      'sw-bone-far',
    ),
    /** Drift mounds against props: the terrain's sand albedo, lit like the terrain. */
    mound: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0, normalMap: tex.ripple, normalScale: new THREE.Vector2(0.4, 0.4), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
    stone: std(
      { color: 0xcdbb98, map: tex.stoneA, normalMap: tex.stoneN, normalScale: new THREE.Vector2(1.2, 1.2), roughness: 0.9, metalness: 0 },
      { weather: { bleach: [1.07, 1.06, 1.03], streak: 0.3, dust: 0.45, drift: 0.3, contactAo: 0.6, aoHeight: 0.6 } },
      'sw-stone',
    ),
    cairn: std(
      { color: 0xffffff, map: tex.stoneA, normalMap: tex.stoneN, normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.88, metalness: 0 },
      { weather: { bleach: [1.05, 1.04, 1.02], streak: 0.15, dust: 0.3, drift: 0.25, contactAo: 0.55, aoHeight: 0.35 } },
      'sw-cairn',
    ),
    wood: std(
      { color: 0x6e5a44, map: tex.woodA, normalMap: tex.woodN, normalScale: new THREE.Vector2(1.2, 1.2), roughness: 0.92, metalness: 0 },
      { weather: { bleach: [1.52, 1.68, 1.78], streak: 0.15, dust: 0.4, drift: 0.5, contactAo: 0.55, aoHeight: 0.6 } },
      'sw-wood',
    ),
    clay: std(
      { color: 0x9a6446, map: tex.stoneA, normalMap: tex.stoneN, normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.82, metalness: 0 },
      { weather: { bleach: [1.08, 1.06, 1.03], streak: 0.1, dust: 0.5, drift: 0.4, contactAo: 0.6, aoHeight: 0.3 } },
      'sw-clay',
    ),
    canvas: std(
      { color: 0xd8c9a8, map: tex.cloth, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.95, metalness: 0 },
      { sway: 3, weather: { bleach: [1.05, 1.05, 1.03], streak: 0.1, dust: 0.25, drift: 0.4, contactAo: 0.6, aoHeight: 0.4 } },
      'sw-canvas',
    ),
    rag: std(
      { color: 0xc43a2a, map: tex.cloth, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.95, metalness: 0 },
      { sway: 3, weather: { bleach: [1.15, 1.08, 1.05], streak: 0, dust: 0.1, drift: 0.05, contactAo: 1, aoHeight: 0.1 } },
      'sw-rag',
    ),
    trunk: std(
      { color: 0xffffff, map: tex.barkA, normalMap: tex.barkN, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 0.93, metalness: 0 },
      { sway: 1, weather: { bleach: [1.04, 1.03, 1.02], streak: 0.1, dust: 0.05, drift: 0.35, contactAo: 0.6, aoHeight: 0.6 } },
      'sw-trunk',
    ),
    frond: std(
      { color: 0xffffff, map: tex.leaf, alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: true, roughness: 0.78, metalness: 0 },
      { sway: 1, weather: { bleach: [1.06, 1.06, 1.0], streak: 0, dust: 0.0, drift: 0.01, contactAo: 1, aoHeight: 0.1 } },
      'sw-frond',
    ),
    reed: std(
      { color: 0xffffff, side: THREE.DoubleSide, vertexColors: true, roughness: 0.8, metalness: 0 },
      { sway: 2, weather: { bleach: [1.04, 1.04, 1.0], streak: 0, dust: 0.0, drift: 0.2, contactAo: 0.55, aoHeight: 0.5 } },
      'sw-reed',
    ),
  };
  m.depthCanvas = depth({ map: tex.cloth, alphaTest: 0.5 }, 3, 'sw-d-canvas');
  m.depthTrunk = depth({}, 1, 'sw-d-trunk');
  m.depthFrond = depth({ map: tex.leaf, alphaTest: 0.45 }, 1, 'sw-d-frond');
  m.depthReed = depth({}, 2, 'sw-d-reed');
  m.canvas.shadowSide = THREE.DoubleSide;
  m.frond.shadowSide = THREE.DoubleSide;
  m.reed.shadowSide = THREE.DoubleSide;
  return m;
}

// ---------------------------------------------------------------------------------------
// Geometry construction

/** Growable vertex/index buffers with named extra attributes. */
class GeoBuilder {
  /** @param {Record<string, number>} extra name -> item size */
  constructor(extra = {}) {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.idx = [];
    /** @type {Record<string, {size: number, a: number[]}>} */
    this.ex = {};
    for (const [k, s] of Object.entries(extra)) this.ex[k] = { size: s, a: [] };
  }
  get count() {
    return this.p.length / 3;
  }
  /**
   * @param {number} x @param {number} y @param {number} z
   * @param {number} nx @param {number} ny @param {number} nz
   * @param {number} u @param {number} v
   * @param {Record<string, number[]>} [ex]
   */
  vert(x, y, z, nx, ny, nz, u, v, ex) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.uv.push(u, v);
    for (const k in this.ex) {
      const e = this.ex[k];
      const val = ex?.[k];
      for (let i = 0; i < e.size; i++) e.a.push(val ? val[i] : 0);
    }
    return this.count - 1;
  }
  tri(a, b, c) {
    this.idx.push(a, b, c);
  }
  /**
   * Append an indexed or non-indexed geometry transformed by `m`.
   * @param {THREE.BufferGeometry} g
   * @param {THREE.Matrix4} m
   * @param {Record<string, number[]>} [ex]
   */
  append(g, m, ex) {
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const uv = g.attributes.uv;
    const base = this.count;
    const v = new THREE.Vector3();
    const nn = new THREE.Vector3();
    const per = {};
    for (const k in this.ex) {
      if (ex?.[k] || !g.attributes[k]) per[k] = ex?.[k];
    }
    const vals = {};
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      nn.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
      for (const k in this.ex) {
        if (k in per) vals[k] = per[k];
        else {
          const a = g.attributes[k];
          const arr = (vals[k] = []);
          for (let c = 0; c < a.itemSize; c++) arr.push(a.array[i * a.itemSize + c]);
        }
      }
      this.vert(v.x, v.y, v.z, nn.x, nn.y, nn.z, uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0, vals);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.idx.push(base + g.index.getX(i));
    else for (let i = 0; i < pos.count; i++) this.idx.push(base + i);
  }
  /** @returns {THREE.BufferGeometry} */
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    for (const [k, e] of Object.entries(this.ex)) g.setAttribute(k, new THREE.Float32BufferAttribute(e.a, e.size));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();

/**
 * Sweep an elliptical section along `pts` into `b`, with seam-free grid normals.
 * @param {GeoBuilder} b
 * @param {THREE.Vector3[]} pts path points
 * @param {THREE.Vector3} ref reference for the section's first axis (projected off the tangent)
 * @param {(i: number, theta: number) => [number, number]} radius section radii at ring i
 * @param {number} m radial segments
 * @param {{ uScale?: number, vTiles?: number, displace?: (p: THREE.Vector3, n: THREE.Vector3, i: number, j: number) => void,
 *           extra?: (i: number, j: number, p: THREE.Vector3) => Record<string, number[]> }} [o]
 * @returns {{ start: number, rings: number, m: number }}
 */
function sweepTube(b, pts, ref, radius, m, o = {}) {
  const n = pts.length;
  const P = new Float32Array(n * (m + 1) * 3);
  const NA = new Float32Array(n * (m + 1) * 3);
  const U = new Float32Array(n);
  let arc = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) arc += pts[i].distanceTo(pts[i - 1]);
    U[i] = arc;
    _t.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
    _a.copy(ref).addScaledVector(_t, -ref.dot(_t)).normalize();
    _b.crossVectors(_t, _a);
    for (let j = 0; j <= m; j++) {
      const th = (j / m) * TAU;
      const [ra, rb] = radius(i, th);
      const c = Math.cos(th);
      const s = Math.sin(th);
      const p = _c.copy(pts[i]).addScaledVector(_a, ra * c).addScaledVector(_b, rb * s);
      const na = new THREE.Vector3().copy(_a).multiplyScalar(c / Math.max(ra, 1e-4)).addScaledVector(_b, s / Math.max(rb, 1e-4)).normalize();
      if (o.displace) o.displace(p, na, i, j);
      const k = (i * (m + 1) + j) * 3;
      P[k] = p.x;
      P[k + 1] = p.y;
      P[k + 2] = p.z;
      NA[k] = na.x;
      NA[k + 1] = na.y;
      NA[k + 2] = na.z;
    }
  }
  const start = b.count;
  const get = (i, j, out) => {
    const k = (i * (m + 1) + j) * 3;
    return out.set(P[k], P[k + 1], P[k + 2]);
  };
  const du = new THREE.Vector3();
  const dv = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const pp = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= m; j++) {
      const jw = j % m;
      get(Math.min(n - 1, i + 1), jw, du).sub(get(Math.max(0, i - 1), jw, tmp));
      get(i, (jw + 1) % m, dv).sub(get(i, (jw - 1 + m) % m, tmp));
      nrm.crossVectors(dv, du);
      const k = (i * (m + 1) + j) * 3;
      if (nrm.lengthSq() < 1e-12) nrm.set(NA[k], NA[k + 1], NA[k + 2]);
      nrm.normalize();
      if (nrm.x * NA[k] + nrm.y * NA[k + 1] + nrm.z * NA[k + 2] < 0) nrm.negate();
      get(i, j, pp);
      b.vert(pp.x, pp.y, pp.z, nrm.x, nrm.y, nrm.z, U[i] * (o.uScale ?? 1), (j / m) * (o.vTiles ?? 1), o.extra ? o.extra(i, j, pp) : undefined);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < m; j++) {
      const a = start + i * (m + 1) + j;
      const c = a + m + 1;
      b.tri(a, a + 1, c);
      b.tri(a + 1, c + 1, c);
    }
  }
  return { start, rings: n, m };
}

/**
 * Close the last ring of a tube with a fan to `apex` (jagged or rounded end).
 * @param {GeoBuilder} b
 * @param {{start: number, rings: number, m: number}} tube
 * @param {THREE.Vector3} apex
 * @param {boolean} atEnd cap the last ring (true) or the first (false)
 * @param {Record<string, number[]>} [ex]
 */
function capTube(b, tube, apex, atEnd, ex) {
  const ring = atEnd ? tube.rings - 1 : 0;
  const first = tube.start + ring * (tube.m + 1);
  const n = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let j = 0; j < tube.m; j++) n.add(p.fromArray(b.p, (first + j) * 3).sub(apex));
  n.multiplyScalar(-1 / tube.m).normalize();
  if (!atEnd) n.negate();
  const base = b.count;
  for (let j = 0; j <= tube.m; j++) {
    p.fromArray(b.p, (first + (j % tube.m)) * 3);
    b.vert(p.x, p.y, p.z, n.x, n.y, n.z, b.uv[(first + j) * 2], b.uv[(first + j) * 2 + 1], ex);
  }
  const c = b.vert(apex.x, apex.y, apex.z, n.x, n.y, n.z, b.uv[first * 2], b.uv[first * 2 + 1], ex);
  for (let j = 0; j < tube.m; j++) {
    if (atEnd) b.tri(base + j, base + j + 1, c);
    else b.tri(base + j + 1, base + j, c);
  }
}

/** Box-projected uv (metres * scale) from positions and normals of an indexed geometry. */
function boxUv(g, scale) {
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    let u;
    let v;
    if (ay >= ax && ay >= az) {
      u = pos.getX(i);
      v = pos.getZ(i);
    } else if (ax >= az) {
      u = pos.getZ(i);
      v = pos.getY(i);
    } else {
      u = pos.getX(i);
      v = pos.getY(i);
    }
    uv[i * 2] = u * scale;
    uv[i * 2 + 1] = v * scale;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * A chiselled stone: icosphere cut by random planes (flat facets, sharp arrises), lumpy,
 * scaled, smooth-shaded. Unit size before scale.
 */
function chiselStone(seed, detail, sx, sy, sz, planes, uvScale = 0.5) {
  const rng = mulberry32(seed);
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.attributes.position;
  const ns = [];
  for (let k = 0; k < planes; k++) {
    const z = rng() * 2 - 1;
    const a = rng() * TAU;
    const r = Math.sqrt(1 - z * z);
    ns.push([r * Math.cos(a), z, r * Math.sin(a), 0.55 + rng() * 0.35]);
  }
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    for (const [nx, ny, nz, d] of ns) {
      const s = v.x * nx + v.y * ny + v.z * nz - d;
      if (s > 0) {
        v.x -= nx * s;
        v.y -= ny * s;
        v.z -= nz * s;
      }
    }
    v.multiplyScalar(0.94 + 0.12 * Math.abs(fbm3(v.x * 2.3, v.y * 2.3, v.z * 2.3, 2, seed)));
    pos.setXYZ(i, v.x * sx, v.y * sy, v.z * sz);
  }
  g.computeVertexNormals();
  return boxUv(g, uvScale);
}

/**
 * An eroded masonry block: rounded box with chipped edges and pitted faces. Uv in metres.
 */
function erodedBlock(w, h, d, seed, chip, taper = 0, seg = 0.13) {
  let g = new THREE.BoxGeometry(w, h, d, Math.ceil(w / seg), Math.ceil(h / seg), Math.ceil(d / seg));
  g.deleteAttribute('uv');
  const nor0 = g.attributes.normal;
  const pos = g.attributes.position;
  const r = Math.min(w, h, d) * 0.12;
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  const hd = d / 2 - r;
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    q.set(Math.max(-hw, Math.min(hw, p.x)), Math.max(-hh, Math.min(hh, p.y)), Math.max(-hd, Math.min(hd, p.z)));
    nrm.subVectors(p, q);
    if (nrm.lengthSq() < 1e-10) nrm.fromBufferAttribute(nor0, i);
    nrm.normalize();
    p.copy(q).addScaledVector(nrm, r);
    const edge = (Math.abs(p.x) > w / 2 - 0.12 ? 1 : 0) + (Math.abs(p.y) > h / 2 - 0.12 ? 1 : 0) + (Math.abs(p.z) > d / 2 - 0.12 ? 1 : 0);
    const n1 = vnoise3(p.x * 6 + seed * 0.001, p.y * 6, p.z * 6, seed);
    const dent = Math.max(0, n1 - 0.15) * chip * (edge >= 2 ? 1.6 : 0.35) + 0.012 * fbm3(p.x * 14, p.y * 14, p.z * 14, 2, seed + 9);
    p.addScaledVector(nrm, -dent);
    if (taper) p.x *= 1 - taper * (0.5 - (p.y / h + 0.5) * 1);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  g.computeVertexNormals();
  return boxUv(g, 1);
}

/** Constant attributes of the structures material on a ruin piece (see structures/kit.js). */
function masonAttributes(g, layer) {
  const n = g.attributes.position.count;
  const w = new Uint8Array(n * 4), s = new Uint8Array(n * 4);
  const y = g.attributes.position, ny = g.attributes.normal;
  for (let i = 0; i < n; i++) {
    w[i * 4 + 1] = 32;
    w[i * 4 + 2] = ny.getY(i) < -0.6 ? 120 : 255;
    w[i * 4 + 3] = layer * 16;
    s[i * 4] = Math.min(255, Math.max(0, 40 - y.getY(i) * 60));
    s[i * 4 + 2] = 90;
  }
  g.setAttribute('aW', new THREE.BufferAttribute(w, 4, true));
  g.setAttribute('aS', new THREE.BufferAttribute(s, 4, true));
  return g;
}

/** Far LOD of a block or voussoir: a 12-triangle box (the normal map carries the detail). */
function lowBlock(w, h, d, taper = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (taper) {
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) * (1 - taper * (0.5 - (pos.getY(i) / h + 0.5))));
    g.computeVertexNormals();
  }
  g.deleteAttribute('uv');
  return boxUv(g, 1);
}

/**
 * A column drum: shallow-fluted barrel with chipped rims, capped. Origin at the bottom centre.
 * `bite` breaks a slab off one side (fraction of the radius).
 */
function columnDrum(seed, lod = 0, bite = 0) {
  const b = new GeoBuilder();
  const R = 0.45;
  const pts = [];
  const rings = lod ? 1 : 6;
  for (let i = 0; i <= rings; i++) pts.push(new THREE.Vector3(0, (i / rings) * DRUM_H, 0));
  const m = lod ? 16 : 24;
  const tube = sweepTube(
    b,
    pts,
    new THREE.Vector3(1, 0, 0),
    (i, th) => {
      const y = i / rings;
      const barrel = 1 + 0.025 * Math.sin(Math.PI * y);
      const flute = 1 - 0.035 * Math.pow(Math.abs(Math.cos(th * 9)), 0.6);
      const rim = Math.min(y, 1 - y);
      const chip = rim < 0.12 ? Math.max(0, vnoise3(Math.cos(th) * 3, y * 4, Math.sin(th) * 3, seed) - 0.1) * 0.12 * (1 - rim / 0.12) : 0;
      const pit = 0.015 * fbm3(Math.cos(th) * 6, y * 5, Math.sin(th) * 6, 2, seed + 3);
      // The break: a plane through one side, rough and leaning.
      const face = Math.cos(th - (seed % 6)) + 0.18 * (y - 0.5);
      const cut = bite > 0 ? Math.min(1, (1 - bite * (1 + 0.25 * vnoise3(y * 3, th * 1.5, 2, seed + 5))) / Math.max(0.2, face)) : 1;
      const r = R * barrel * (cut < 1 ? 1 : flute) * (1 - chip) * cut + pit;
      return [r, r];
    },
    m,
    { uScale: 1, vTiles: Math.round(TAU * R) },
  );
  capTube(b, tube, new THREE.Vector3(0, DRUM_H + 0.01 * vnoise3(1, 2, 3, seed), 0), true);
  capTube(b, tube, new THREE.Vector3(0, 0, 0), false);
  return b.build();
}

/** A three-ring banded capital with a square abacus. Origin at the bottom centre. */
function capital(seed, lod = 0) {
  const b = new GeoBuilder();
  const prof = lod
    ? [
        [0.42, 0],
        [0.5, 0.16],
        [0.56, 0.27],
        [0.64, 0.42],
      ]
    : [
        [0.42, 0],
        [0.46, 0.06],
        [0.42, 0.1],
        [0.5, 0.16],
        [0.46, 0.2],
        [0.56, 0.27],
        [0.52, 0.31],
        [0.64, 0.4],
        [0.64, 0.42],
      ];
  const pts = prof.map(([, y]) => new THREE.Vector3(0, y, 0));
  const tube = sweepTube(
    b,
    pts,
    new THREE.Vector3(1, 0, 0),
    (i, th) => {
      const r = prof[i][0] * (1 - 0.06 * Math.max(0, vnoise3(Math.cos(th) * 4, i, Math.sin(th) * 4, seed)));
      return [r, r];
    },
    lod ? 12 : 24,
    { uScale: 1, vTiles: 3 },
  );
  capTube(b, tube, new THREE.Vector3(0, 0, 0), false);
  const abacus = lod ? lowBlock(1.35, 0.24, 1.35) : erodedBlock(1.35, 0.24, 1.35, seed + 1, 0.05);
  b.append(abacus, new THREE.Matrix4().makeTranslation(0, 0.42 + 0.12, 0));
  return b.build();
}

/**
 * Palm variant: S-curved trunk with ring ridges and a flared base; crown of 14-20 V-section
 * fronds (new ones up, old ones drooping, three dead ones hanging).
 * @returns {{ trunk: THREE.BufferGeometry, fronds: THREE.BufferGeometry, height: number }}
 */
function palmGeometry(variant, lod = 0) {
  const rng = mulberry32(0x9a1 + variant * 7919);
  const H = [7.5, 9.5, 11.5][variant];
  const r0 = 0.27 + 0.03 * variant;
  const segs = lod ? 6 : 20;
  const sides = lod ? 6 : 10;
  const bend = (0.25 + rng() * 0.4) * (rng() < 0.5 ? -1 : 1);
  const crown = 0.9 + 0.25 * rng();
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    pts.push(new THREE.Vector3(bend * t * t * 1.2 - 0.35 * Math.sin(TAU * t) * Math.abs(bend), H * t, 0.25 * Math.sin(Math.PI * t * 1.3) * bend));
  }
  const tb = new GeoBuilder({ aSway: 3 });
  const swayEx = (i) => ({ aSway: [Math.pow(i / segs, 2), 0, 0] });
  const lobePh = rng() * TAU;
  /** Trunk radius: root lobes at the foot, a 10-15% swell and pinch along the trunk. */
  const radiusAt = (t, th) => {
    const y = t * H;
    const foot = 1 - smoothstep(0, 0.07, t);
    const flare = 1 + 0.4 * foot + 0.35 * foot * Math.pow(Math.max(0, Math.cos(th * 5 + lobePh)), 2);
    const swell = 1 + 0.13 * fbm3(y * 0.35, variant * 3.1, 0.5, 2, 0x9a7);
    const top = 1 + 0.25 * smoothstep(0.9, 1, t);
    return r0 * flare * swell * top * (1 - 0.2 * t) * (1 + 0.04 * vnoise3(Math.cos(th) * 2, y * 2, Math.sin(th) * 2, variant));
  };
  sweepTube(
    tb,
    pts,
    new THREE.Vector3(1, 0, 0),
    (i, th) => {
      const r = radiusAt(i / segs, th);
      return [r, r];
    },
    sides,
    { uScale: 1, vTiles: 2, extra: swayEx },
  );
  // Leaf-base stubs ("boots") in a 137.5 degree spiral: worn nearly flush low down, larger
  // and ragged under the crown.
  if (!lod) {
    const T = new THREE.Vector3();
    const R = new THREE.Vector3();
    const B = new THREE.Vector3();
    const C = new THREE.Vector3();
    const U = new THREE.Vector3();
    const v = [];
    const quad = (a, b, c, d, ex) => {
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
      const i0 = tb.vert(a.x, a.y, a.z, n.x, n.y, n.z, 0, 0, ex);
      tb.vert(b.x, b.y, b.z, n.x, n.y, n.z, 0.2, 0, ex);
      tb.vert(c.x, c.y, c.z, n.x, n.y, n.z, 0.2, 0.15, ex);
      tb.vert(d.x, d.y, d.z, n.x, n.y, n.z, 0, 0.15, ex);
      tb.tri(i0, i0 + 1, i0 + 2);
      tb.tri(i0, i0 + 2, i0 + 3);
    };
    const tri = (a, b, c, ex) => {
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      const i0 = tb.vert(a.x, a.y, a.z, n.x, n.y, n.z, 0, 0, ex);
      tb.vert(b.x, b.y, b.z, n.x, n.y, n.z, 0.2, 0, ex);
      tb.vert(c.x, c.y, c.z, n.x, n.y, n.z, 0.1, 0.15, ex);
      tb.tri(i0, i0 + 1, i0 + 2);
    };
    for (let k = 0; ; k++) {
      const t = 0.3 + k * 0.0125;
      if (t > 0.985) break;
      const th = k * 2.39996;
      const fi = t * segs;
      const i0 = Math.min(segs - 1, Math.floor(fi));
      C.lerpVectors(pts[i0], pts[i0 + 1], fi - i0);
      U.subVectors(pts[i0 + 1], pts[i0]).normalize();
      R.set(Math.cos(th), 0, Math.sin(th)).addScaledVector(U, -Math.sin(th) * U.z - Math.cos(th) * U.x).normalize();
      T.crossVectors(U, R).normalize();
      const r = radiusAt(t, th) * 0.96;
      const age = smoothstep(0.3, 0.97, t);
      const jag = rng();
      const w = (0.16 + 0.1 * age) * (0.85 + 0.3 * rng());
      const h = 0.1 + 0.05 * age;
      const p = (0.03 + 0.28 * age * age) * (0.7 + 0.6 * jag);
      const ex = { aSway: [t * t, 0, 0] };
      B.copy(C).addScaledVector(R, r);
      v.length = 0;
      for (const [sT, sU] of [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ]) v.push(B.clone().addScaledVector(T, sT * w).addScaledVector(U, sU * h));
      const tipL = B.clone().addScaledVector(R, p).addScaledVector(U, p * (0.5 + 0.4 * jag) + h * 0.2).addScaledVector(T, -w * (0.25 + 0.15 * rng()));
      const tipR = B.clone().addScaledVector(R, p * (0.8 + 0.3 * rng())).addScaledVector(U, p * (0.5 + 0.4 * jag) + h * 0.1).addScaledVector(T, w * (0.25 + 0.15 * rng()));
      quad(v[3], v[2], tipR, tipL, ex);
      quad(v[1], v[0], tipL, tipR, ex);
      tri(v[0], v[3], tipL, ex);
      tri(v[2], v[1], tipR, ex);
    }
  }
  const top = pts[pts.length - 1];
  const fb = new GeoBuilder({ aSway: 3, color: 3 });
  const nF = lod ? 14 : 22 + Math.floor(rng() * 7);
  const nDead = lod ? 3 : 10 + Math.floor(rng() * 4);
  const green0 = new THREE.Color(0x5f7038);
  const green1 = new THREE.Color(0x9a9450);
  const dead = new THREE.Color(0x8c7148);
  const col = new THREE.Color();
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3();
  const down = new THREE.Vector3();
  const P = new THREE.Vector3();
  for (let k = 0; k < nF + nDead; k++) {
    const isDead = k >= nF;
    const az = k * 2.39996 + rng() * 0.3;
    const age = isDead ? 1 : k / nF;
    // The dead skirt hangs close along the trunk under the crown.
    const elev = isDead ? -1.42 - rng() * 0.12 : 1.05 - age * 1.55 + (rng() - 0.5) * 0.2;
    const len = (isDead ? 2.2 + rng() * 1.2 : 3.8 + rng() * 1.5 - (age < 0.12 ? 1.0 : 0)) * (isDead ? 1 : crown);
    const wmax = isDead ? 0.5 + rng() * 0.3 : (1.7 + rng() * 0.4) * crown;
    const droop = isDead ? 0.02 : 0.1 + age * 0.22;
    dir.set(Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev));
    P.copy(top).addScaledVector(dir, isDead ? 0.32 : 0.15);
    P.y -= isDead ? 0.35 + rng() * 0.4 : 0.05;
    const S = lod ? 3 : isDead ? 3 : 5;
    const ph = rng() * TAU;
    const tint = 0.85 + rng() * 0.3;
    const base = fb.count;
    for (let i = 0; i <= S; i++) {
      const t = i / S;
      side.set(-dir.z, 0, dir.x);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      side.normalize();
      down.crossVectors(side, dir).normalize();
      if (down.y > 0) down.negate();
      const wdt = wmax * Math.pow(Math.sin(Math.PI * (0.1 + 0.85 * t)), 0.8) * (isDead ? 0.6 : 1);
      const v = isDead ? 0.15 : 0.5;
      if (isDead) col.copy(dead).multiplyScalar(tint);
      else col.copy(green0).lerp(green1, t * 0.7 + age * 0.3).multiplyScalar(tint);
      const ex = { aSway: [1, Math.pow(t, 1.4) * (isDead ? 0.35 : 1), ph], color: [col.r, col.g, col.b] };
      const twist = 0.25 * t * (k % 2 ? 1 : -1);
      for (let s = 0; s < 3; s++) {
        const o = (s - 1) * wdt * 0.5;
        const dy = s === 1 ? 0 : -Math.abs(o) * v;
        const px = P.x + side.x * o * Math.cos(twist) + down.x * dy;
        const py = P.y + side.y * o + down.y * dy + o * Math.sin(twist) * 0.5;
        const pz = P.z + side.z * o * Math.cos(twist) + down.z * dy;
        fb.vert(px, py, pz, -down.x, -down.y, -down.z, t, s / 2, ex);
      }
      const stepLen = len / S;
      P.addScaledVector(dir, stepLen);
      dir.y -= droop * (0.6 + t);
      dir.normalize();
    }
    for (let i = 0; i < S; i++) {
      const a = base + i * 3;
      for (let s = 0; s < 2; s++) {
        fb.tri(a + s, a + 3 + s, a + s + 1);
        fb.tri(a + s + 1, a + 3 + s, a + 4 + s);
      }
    }
  }
  const fronds = fb.build();
  fronds.computeVertexNormals();
  return { trunk: tb.build(), fronds, height: H };
}

/**
 * Litter under a palm: three or four dead fronds lying on the sand (no lean, sits at the
 * ground). Same vertex layout as the crown so it shares the frond material.
 */
function palmLitter(seed) {
  const rng = mulberry32(seed);
  const fb = new GeoBuilder({ aSway: 3, color: 3 });
  const dead = new THREE.Color(0x8a7046);
  const n = 3 + Math.floor(rng() * 2);
  for (let k = 0; k < n; k++) {
    const az = rng() * TAU;
    const r0 = 0.6 + rng() * 1.6;
    const len = 2.2 + rng() * 1.4;
    const ca = Math.cos(az + (rng() - 0.5) * 1.2);
    const sa = Math.sin(az + (rng() - 0.5) * 1.2);
    const x0 = Math.cos(az) * r0;
    const z0 = Math.sin(az) * r0;
    const S = 4;
    const base = fb.count;
    const tint = 0.8 + rng() * 0.35;
    for (let i = 0; i <= S; i++) {
      const t = i / S;
      const w = 0.55 * Math.pow(Math.sin(Math.PI * (0.1 + 0.85 * t)), 0.8);
      const cx = x0 + ca * len * t;
      const cz = z0 + sa * len * t;
      const y = 0.04 + 0.12 * Math.sin(Math.PI * t) * rng();
      for (let s = 0; s < 3; s++) {
        const o = (s - 1) * w * 0.5;
        fb.vert(cx - sa * o, y + (s === 1 ? 0.05 : 0), cz + ca * o, 0, 1, 0, t, s / 2, { aSway: [0, 0.05 * t, k], color: [dead.r * tint, dead.g * tint, dead.b * tint] });
      }
    }
    for (let i = 0; i < S; i++) {
      const a = base + i * 3;
      for (let s = 0; s < 2; s++) {
        fb.tri(a + s, a + 3 + s, a + s + 1);
        fb.tri(a + s + 1, a + 3 + s, a + 4 + s);
      }
    }
  }
  const g = fb.build();
  g.computeVertexNormals();
  return g;
}

/** A reed cluster: 20-40 tapered, bending blades, some with seed heads. Vertex coloured. */
function reedCluster(variant) {
  const rng = mulberry32(0x4eed + variant * 131);
  const b = new GeoBuilder({ aSway: 3, color: 3 });
  const base = new THREE.Color(0x6f7a3e);
  const tip = new THREE.Color(0xb5a25a);
  const head = new THREE.Color(0x5a4430);
  const col = new THREE.Color();
  const n = 40 + Math.floor(rng() * 25);
  for (let k = 0; k < n; k++) {
    const a = rng() * TAU;
    const r = Math.sqrt(rng()) * 1.1;
    const x0 = Math.cos(a) * r;
    const z0 = Math.sin(a) * r;
    const H = 1.2 + rng() * 1.0;
    const lean = 0.1 + rng() * 0.35;
    const la = a + (rng() - 0.5);
    const w0 = 0.035 + rng() * 0.025;
    const face = rng() * TAU;
    const fx = Math.cos(face);
    const fz = Math.sin(face);
    const ph = rng() * TAU;
    const S = 4;
    const first = b.count;
    let px = 0;
    let pz = 0;
    for (let i = 0; i <= S; i++) {
      const t = i / S;
      const y = H * t;
      px = x0 + Math.cos(la) * lean * t * t * H * 0.4;
      pz = z0 + Math.sin(la) * lean * t * t * H * 0.4;
      const w = w0 * (1 - t * 0.92);
      col.copy(base).lerp(tip, Math.pow(t, 1.3));
      const ex = { aSway: [t * t, 0, ph], color: [col.r, col.g, col.b] };
      b.vert(px - fx * w, y, pz - fz * w, -fz, 0.2, fx, 0, t, ex);
      b.vert(px + fx * w, y, pz + fz * w, -fz, 0.2, fx, 1, t, ex);
    }
    for (let i = 0; i < S; i++) {
      const a0 = first + i * 2;
      b.tri(a0, a0 + 1, a0 + 2);
      b.tri(a0 + 1, a0 + 3, a0 + 2);
    }
    if (rng() < 0.3) {
      const hb = b.count;
      const ex = { aSway: [1, 0, ph], color: [head.r, head.g, head.b] };
      const L = 0.16;
      for (let s = 0; s < 6; s++) {
        const aa = (s / 6) * TAU;
        b.vert(px + Math.cos(aa) * 0.025, H, pz + Math.sin(aa) * 0.025, Math.cos(aa), 0, Math.sin(aa), 0, 0, ex);
        b.vert(px + Math.cos(aa) * 0.025, H + L, pz + Math.sin(aa) * 0.025, Math.cos(aa), 0, Math.sin(aa), 0, 1, ex);
      }
      for (let s = 0; s < 6; s++) {
        const a0 = hb + s * 2;
        const a1 = hb + ((s + 1) % 6) * 2;
        b.tri(a0, a1, a0 + 1);
        b.tri(a1, a1 + 1, a0 + 1);
      }
    }
  }
  return b.build();
}

/** A clay jar (optionally broken). Origin at the bottom centre. */
function jarGeometry(seed, broken) {
  const b = new GeoBuilder();
  const prof = [
    [0.1, 0],
    [0.17, 0.05],
    [0.23, 0.18],
    [0.24, 0.3],
    [0.2, 0.42],
    [0.09, 0.5],
    [0.075, 0.56],
    [0.095, 0.6],
  ];
  const cut = broken ? 4 + (seed % 2) : prof.length;
  const pts = prof.slice(0, cut).map(([, y]) => new THREE.Vector3(0, y, 0));
  const tube = sweepTube(
    b,
    pts,
    new THREE.Vector3(1, 0, 0),
    (i, th) => {
      const r = prof[i][0] * (1 + 0.03 * vnoise3(Math.cos(th) * 3, i, Math.sin(th) * 3, seed));
      return [r, r];
    },
    14,
    { uScale: 1, vTiles: 1 },
  );
  capTube(b, tube, new THREE.Vector3(0, 0, 0), false);
  if (broken) capTube(b, tube, new THREE.Vector3(0.03, prof[cut - 1][1] - 0.1, 0), true);
  return b.build();
}

/** Cloth surface between two curves (each a function of s in 0..1). */
function clothBetween(b, A, B, nu, nv, sag, ex) {
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const start = b.count;
  for (let j = 0; j <= nv; j++) {
    const v = j / nv;
    for (let i = 0; i <= nu; i++) {
      const u = i / nu;
      A(u, p);
      B(u, q);
      p.lerp(q, v);
      p.y -= sag * Math.sin(Math.PI * v) * (0.6 + 0.4 * Math.sin(Math.PI * u));
      b.vert(p.x, p.y, p.z, 0, 1, 0, v, 1 - u, ex(u, v));
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = start + j * (nu + 1) + i;
      b.tri(a, a + nu + 1, a + 1);
      b.tri(a + 1, a + nu + 1, a + nu + 2);
    }
  }
}

/**
 * One sand-sledge wreck in local space (x along the runners, y up, z across; the deck sits
 * at y = 0.35): heavy runners curling up into a prow, a plank bed with cross-beams and side
 * boards, bent-wood hoops with partial canvas, and a crate or a jar left on the bed.
 * Appends into the `wood`, `canvas` and `clay` builders, transformed by `m` (local to
 * wreck space). `groundAt(x, z)` gives the terrain height under a wreck-space point: hoop
 * feet and the runners' tail are carried down into the sand wherever they would end in the air.
 */
function sledgeParts(seed, wood, canvas, clay, m, exOf, groundAt) {
  const rng = mulberry32(seed);
  const tmp = new GeoBuilder({ aGround: 1, aSand: 3 });
  const L = 7;
  const DECK = 0.35;
  const up = new THREE.Vector3(0, 1, 0).transformDirection(m);
  const wp = new THREE.Vector3();
  /** Local depth to push a local point down so it ends 0.2 m under the sand. */
  const sinkBy = (p) => {
    wp.copy(p).applyMatrix4(m);
    const over = wp.y - (groundAt(wp.x, wp.z) - 0.2);
    return over > 0 ? over / Math.max(0.5, up.y) : 0;
  };
  const prowRise = 1.15 + rng() * 0.35;
  // Runners: 14 x 13 cm, curling up 1.15-1.5 m into the prow, a small kick at the tail.
  const runner = (z, i, n) => {
    const x = -L / 2 + (i / n) * (L + 0.6);
    const f = smoothstep(1.6, L / 2 + 0.6, x);
    const back = smoothstep(-3.0, -3.5, x);
    return new THREE.Vector3(Math.min(x, L / 2 + 0.3 - 0.25 * f), 0.12 + f * f * prowRise + back * 0.22, z);
  };
  const broken = rng() < 0.25 ? (rng() < 0.5 ? -1 : 1) : 0;
  for (const z of [-0.78, 0.78]) {
    const pts = [];
    for (let i = 0; i <= 22; i++) pts.push(runner(z, i, 22));
    if (broken && Math.sign(z) === broken) pts.length = 14 + Math.floor(rng() * 4);
    const tail = pts[0];
    const drop = sinkBy(tail);
    if (drop > 0) pts.unshift(tail.clone().add(new THREE.Vector3(-0.15, -drop - 0.1, 0)));
    sweepTube(tmp, pts, new THREE.Vector3(0, 1, 0), () => [0.07, 0.065], 8, { uScale: 1, vTiles: 0.4 });
  }
  // Prow: curved planks between the runner tips.
  for (let k = 0; k < 5; k++) {
    if (broken && rng() < 0.4) continue;
    const z = -0.62 + k * 0.31;
    const pts = [];
    for (let i = 12; i <= 22; i++) pts.push(runner(z, i, 22).add(new THREE.Vector3(-0.04, 0.05, 0)));
    sweepTube(tmp, pts, new THREE.Vector3(0, 0, 1), () => [0.145, 0.025], 6, { uScale: 1, vTiles: 0.3 });
  }
  // Cross-beams under the deck, the deck planks and the side boards.
  for (let k = 0; k < 4; k++) {
    const beam = erodedBlock(0.13, 0.12, 1.85, seed + 60 + k, 0.03, 0, 0.3);
    tmp.append(beam, new THREE.Matrix4().makeTranslation(-2.6 + k * 1.7, DECK - 0.09, 0));
  }
  for (let k = 0; k < 7; k++) {
    if (rng() < 0.18) continue;
    const len = rng() < 0.25 ? 1.5 + rng() * 2.5 : 5.4;
    const plank = erodedBlock(len, 0.05, 0.21, seed + k * 7, 0.02, 0, 0.3);
    const x0 = len < 5 ? (rng() < 0.5 ? -2.7 + len / 2 : 2.4 - len / 2) : -0.15;
    tmp.append(plank, new THREE.Matrix4().makeRotationY((rng() - 0.5) * 0.04).setPosition(x0, DECK - 0.01 + (rng() - 0.5) * 0.02, -0.69 + k * 0.23));
  }
  for (const z of [-0.88, 0.88]) {
    const h = rng() < 0.3 ? 0.18 : 0.34;
    const len = rng() < 0.3 ? 2.5 + rng() * 2 : 5.4;
    const board = erodedBlock(len, h, 0.05, seed + 40 + (z > 0 ? 1 : 0), 0.03, 0, 0.3);
    tmp.append(board, new THREE.Matrix4().makeRotationX((rng() - 0.5) * 0.08 + (z > 0 ? -0.12 : 0.12)).setPosition(-0.15 - (5.4 - len) / 2, DECK + h / 2, z));
  }
  // Hoops (6-8 cm bent wood), legs running down past the deck into the sand.
  const hoopX = [-2.2, -0.75, 0.75, 2.2];
  const hoopTop = [];
  for (let h = 0; h < 4; h++) {
    const brk = rng() < 0.3 ? 0.4 + rng() * 0.4 : 1;
    const lean = (rng() - 0.5) * 0.25;
    const hoopAt = (a) => {
      const y = DECK + Math.sin(a) * 1.8;
      return new THREE.Vector3(hoopX[h] + lean * (y - DECK) * 0.3, y, -Math.cos(a) * 0.86);
    };
    const pts = [];
    const legA = hoopAt(0).add(new THREE.Vector3(0, -0.3, 0));
    legA.y -= sinkBy(legA);
    pts.push(legA);
    for (let i = 0; i <= 16 * brk; i++) pts.push(hoopAt(Math.PI * (i / 16)));
    if (brk === 1) {
      const legB = hoopAt(Math.PI).add(new THREE.Vector3(0, -0.3, 0));
      legB.y -= sinkBy(legB);
      pts.push(legB);
    }
    hoopTop.push(brk === 1 ? lean : null);
    sweepTube(tmp, pts, new THREE.Vector3(1, 0, 0), () => [0.032, 0.038], 6, { uScale: 1, vTiles: 0.3 });
  }
  // Partial canvas over two or three neighbouring intact hoops, plus hanging strips.
  const hoopCurve = (h, s0, s1) => (u, out) => {
    const a = Math.PI * (s0 + (s1 - s0) * u);
    const y = DECK + Math.sin(a) * 1.8;
    return out.set(hoopX[h] + (hoopTop[h] ?? 0) * (y - DECK) * 0.3, y + 0.05, -Math.cos(a) * 0.86);
  };
  const ctmp = new GeoBuilder({ aGround: 1, aSand: 3, aSway: 3 });
  let draped = 0;
  const h0 = Math.floor(rng() * 2);
  for (let h = h0; h < 3 && draped < 2; h++) {
    if (hoopTop[h] === null || hoopTop[h + 1] === null) continue;
    const s0 = 0.02 + rng() * 0.2;
    const s1 = 0.6 + rng() * 0.38;
    clothBetween(ctmp, hoopCurve(h, s0, s1), hoopCurve(h + 1, s0, s1), 12, 6, 0.2, (u, v) => ({ aSway: [u * 2, 0.35 * Math.sin(Math.PI * v), h * 1.3], ...exOf }));
    draped++;
  }
  for (let h = 0; h < 4; h++) {
    if (hoopTop[h] === null || rng() < 0.5) continue;
    const a = Math.PI * (0.2 + rng() * 0.6);
    const top = new THREE.Vector3(hoopX[h], DECK + Math.sin(a) * 1.8, -Math.cos(a) * 0.86);
    const len = 0.8 + rng() * 0.8;
    clothBetween(
      ctmp,
      (u, out) => out.set(top.x - 0.22, top.y - u * len, top.z + u * 0.05),
      (u, out) => out.set(top.x + 0.22, top.y - u * len, top.z + u * 0.05),
      6,
      1,
      0,
      (u) => ({ aSway: [u * 2, u, h * 2.1], ...exOf }),
    );
  }
  // One jar and a crate still on the bed.
  if (rng() < 0.7) {
    const g = jarGeometry(seed + 17, rng() < 0.4);
    clay.append(g, m.clone().multiply(new THREE.Matrix4().makeTranslation(-1.5 + rng() * 3, DECK, (rng() - 0.5) * 0.9)), exOf);
    g.dispose();
  }
  if (rng() < 0.6) {
    const crate = erodedBlock(0.7, 0.5, 0.55, seed + 77, 0.04, 0, 0.18);
    tmp.append(crate, new THREE.Matrix4().compose(new THREE.Vector3(-1 + rng() * 2, DECK + 0.25, (rng() - 0.5) * 0.5), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * TAU), new THREE.Vector3(1, 1, 1)));
  }
  const g = tmp.build();
  wood.append(g, m, exOf);
  g.dispose();
  if (ctmp.count) {
    const cg = ctmp.build();
    cg.computeVertexNormals();
    canvas.append(cg, m, exOf);
    cg.dispose();
  }
}

/** A bale: a squat, rope-banded roll of cloth. Origin at its centre, axis along x. */
function baleGeometry(seed) {
  const b = new GeoBuilder();
  const pts = [];
  for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(-0.45 + (i / 8) * 0.9, 0, 0));
  const tube = sweepTube(
    b,
    pts,
    new THREE.Vector3(0, 1, 0),
    (i, th) => {
      const x = i / 8;
      const band = 1 - 0.07 * (Math.exp(-(((x - 0.28) / 0.05) ** 2)) + Math.exp(-(((x - 0.72) / 0.05) ** 2)));
      const end = Math.sqrt(Math.max(0.15, 1 - Math.pow(Math.abs(x - 0.5) * 2, 6)));
      const r = 0.3 * band * end * (1 + 0.05 * vnoise3(Math.cos(th) * 2, x * 3, Math.sin(th) * 2, seed));
      return [r, r * 0.85];
    },
    12,
    { uScale: 1, vTiles: 1 },
  );
  capTube(b, tube, new THREE.Vector3(0.47, 0, 0), true);
  capTube(b, tube, new THREE.Vector3(-0.47, 0, 0), false);
  return b.build();
}

/**
 * A cairn slab: an irregular polygon extruded with flat, parallel top and bottom faces,
 * bevelled and chipped at the edges. Unit width (x and z), unit thickness, sitting on y = 0.
 */
function slabStone(seed) {
  const rng = mulberry32(seed);
  const shape = new THREE.Shape();
  const n = 6 + Math.floor(rng() * 3);
  const elong = 0.62 + rng() * 0.2;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + (rng() - 0.5) * 0.5;
    const r = 0.5 * (0.7 + rng() * 0.3);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r * elong;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  let g = new THREE.ExtrudeGeometry(shape, { depth: 0.6, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.05, bevelSegments: 1, steps: 2, curveSegments: 1 });
  g.rotateX(-Math.PI / 2);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g, 1e-4);
  g.computeBoundingBox();
  const bb = g.boundingBox;
  g.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  const sx = 1 / (bb.max.x - bb.min.x);
  const sy = 1 / (bb.max.y - bb.min.y);
  g.scale(sx, sy, sx);
  // Chip the rims: dents where noise is high, strongest on the edges.
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const rim = Math.min(v.y, 1 - v.y);
    const c = Math.max(0, vnoise3(v.x * 7, v.y * 3, v.z * 7, seed) - 0.15);
    const k = 1 - c * 0.22 * (rim < 0.25 ? 1 : 0.3);
    pos.setXYZ(i, v.x * k, v.y + (v.y > 0.5 ? -1 : 1) * c * 0.08 * (rim < 0.2 ? 1 : 0), v.z * k);
  }
  g.computeVertexNormals();
  return boxUv(g, 1.3);
}

/**
 * Append a sand drift mound to `b` (wreck/site-relative coordinates, origin `ox, oz`): an
 * asymmetric dome conformed to the terrain, heaped against an object and trailing
 * downwind. Rim vertices sit just under the ground so it blends into the dune surface.
 * @param {GeoBuilder} b with a `color` attribute
 * @param {(x: number, z: number) => number} heightAt world height
 * @param {number} x world centre @param {number} z
 * @param {number} rx half extent across the wind @param {number} rz half extent along the wind (upwind side)
 * @param {number} h peak height @param {number} tail downwind stretch factor
 * @param {{x: number, z: number}} wind unit downwind direction
 * @param {number} ox @param {number} oz origin subtracted from positions
 * @param {{r: number, g: number, b: number}} col linear albedo
 * @param {number} seed
 */
function addMound(b, heightAt, x, z, rx, rz, h, tail, wind, ox, oz, col, seed) {
  const R = 6;
  const A = 14;
  const base = b.count;
  const px = -wind.z;
  const pz = wind.x;
  const ids = [];
  for (let i = 0; i <= R; i++) {
    const r = i / R;
    for (let j = 0; j < A; j++) {
      const a = (j / A) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const along = sa >= 0 ? rz * (1 + tail) : rz;
      const n = 1 + 0.18 * vnoise3(ca * 2, sa * 2, r * 2, seed);
      const lx = ca * rx * r * n;
      const lz = sa * along * r * n;
      const wx = x + px * lx + wind.x * lz;
      const wz = z + pz * lx + wind.z * lz;
      const prof = Math.pow(1 - r * r, 1.6);
      const y = heightAt(wx, wz) + h * prof - (i === R ? 0.08 : 0);
      ids.push(b.vert(wx - ox, y, wz - oz, 0, 1, 0, wx / 3, wz / 3, { color: [col.r, col.g, col.b] }));
      if (i === 0) break;
    }
  }
  // Fan around the centre, then quads between rings.
  for (let j = 0; j < A; j++) b.tri(base, base + 1 + j, base + 1 + ((j + 1) % A));
  for (let i = 1; i < R; i++) {
    const r0 = base + 1 + (i - 1) * A;
    const r1 = base + 1 + i * A;
    for (let j = 0; j < A; j++) {
      const j1 = (j + 1) % A;
      b.tri(r0 + j, r1 + j, r0 + j1);
      b.tri(r0 + j1, r1 + j, r1 + j1);
    }
  }
}

/**
 * A vertebra in local space (x along the spine toward the head, y up): a half-buried
 * centrum, a tall spinous process raking back, two transverse processes and the neural
 * arch, all eroded. Origin on the sand under the centrum.
 * @param {number} seed
 * @param {number} spineH process height above the sand (4-8 m)
 * @param {number} lod 0 near, 1 far
 */
function vertebraGeometry(seed, spineH, lod) {
  const rng = mulberry32(seed);
  const b = new GeoBuilder();
  const cR = 1.7 + rng() * 0.4;
  const centrum = chiselStone(seed, lod ? 0 : 2, 1.15, 1, 1, 8, 0.25);
  b.append(centrum, new THREE.Matrix4().compose(new THREE.Vector3(0, cR * 0.15, 0), new THREE.Quaternion(), new THREE.Vector3(cR * 1.1, cR, cR)));
  centrum.dispose();
  const segs = lod ? 4 : 9;
  const rad = lod ? 5 : 8;
  // Spinous process: a flattened blade rising from the arch, raking toward the tail.
  const rake = -(0.25 + rng() * 0.35);
  const spine = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    spine.push(new THREE.Vector3(rake * t * t * spineH, cR * 0.9 + t * (spineH - cR * 0.9), (rng() - 0.5) * 0.08 * spineH * t));
  }
  const tube = sweepTube(
    b,
    spine,
    new THREE.Vector3(1, 0, 0),
    (i, th) => {
      const t = i / segs;
      const w = (1.25 - 0.6 * t) * (1 + 0.15 * vnoise3(Math.cos(th) * 2, t * 6, Math.sin(th) * 2, seed));
      return [w, 0.42 * (1 - 0.45 * t)];
    },
    rad,
    { uScale: 0.25, vTiles: 1 },
  );
  capTube(b, tube, spine[segs].clone().add(new THREE.Vector3(rake * 0.4, 0.25, 0)), true);
  // Transverse processes and the arch, stubby and broken.
  for (const side of [-1, 1]) {
    const len = 2.2 + rng() * 1.6;
    const tp = [];
    for (let i = 0; i <= (lod ? 2 : 4); i++) {
      const t = i / (lod ? 2 : 4);
      tp.push(new THREE.Vector3(-0.2 * t, cR * 0.55 + 0.6 * t - 0.5 * t * t, side * (cR * 0.6 + t * len)));
    }
    const tt = sweepTube(b, tp, new THREE.Vector3(1, 0, 0), (i) => [0.65 - 0.25 * (i / tp.length), 0.38 - 0.12 * (i / tp.length)], rad, { uScale: 0.25, vTiles: 1 });
    capTube(b, tt, tp[tp.length - 1].clone().add(new THREE.Vector3(0, -0.1, side * 0.2)), true);
  }
  const g = b.build();
  // Erode everything a little so no surface is smooth.
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const d = 0.18 * fbm3(x * 0.6, y * 0.6, z * 0.6, 2, seed + 4) + 0.06 * fbm3(x * 2.2, y * 2.2, z * 2.2, 2, seed + 5);
    pos.setXYZ(i, x + nor.getX(i) * d, y + nor.getY(i) * d, z + nor.getZ(i) * d);
  }
  g.deleteAttribute('uv');
  return boxUv(g, 1);
}

// ---------------------------------------------------------------------------------------
// Instancing with per-instance distance culling

/**
 * A geometry sharing another's vertex buffers (uploaded once) but free to carry its own
 * instanced attributes, so several InstancedMeshes can use one shape.
 * @param {THREE.BufferGeometry} src
 */
function shareGeo(src) {
  const g = new THREE.BufferGeometry();
  g.setIndex(src.index);
  for (const [k, a] of Object.entries(src.attributes)) if (!(a instanceof THREE.InstancedBufferAttribute)) g.setAttribute(k, a);
  if (!src.boundingSphere) src.computeBoundingSphere();
  g.boundingSphere = src.boundingSphere.clone();
  return g;
}

/**
 * InstancedMesh fed from a CPU list of instances; refresh() keeps those whose distance to the
 * camera lies in [minD, cull). The mesh is frustum culled against the bounding sphere of the
 * kept instances, in the main and the shadow pass alike.
 */
class InstancePool {
  /**
   * @param {THREE.BufferGeometry} geometry (wrapped, never modified)
   * @param {THREE.Material} material
   * @param {number} capacity
   * @param {number} cull metres
   * @param {{ depth?: THREE.Material, shadow?: boolean, reflect?: boolean, minD?: number }} [o]
   */
  constructor(geometry, material, capacity, cull, o = {}) {
    this.cap = capacity;
    this.cull = cull;
    this.minD = o.minD ?? 0;
    this.mats = new Float32Array(capacity * 16);
    this.xz = new Float32Array(capacity * 2);
    this.prio = new Float32Array(capacity);
    this.gr = new Float32Array(capacity);
    this.sd = new Float32Array(capacity * 3);
    this.n = 0;
    const g = shareGeo(geometry);
    this.aGround = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.aSand = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    g.setAttribute('aGround', this.aGround);
    g.setAttribute('aSand', this.aSand);
    this.mesh = new THREE.InstancedMesh(g, material, capacity);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.castShadow = o.shadow ?? true;
    this.mesh.receiveShadow = true;
    if (o.depth) this.mesh.customDepthMaterial = o.depth;
    if (o.reflect) this.mesh.layers.enable(CONV.REFLECT_LAYER);
  }
  /**
   * @param {THREE.Matrix4} m
   * @param {number} ground
   * @param {{r: number, g: number, b: number}} sand
   * @param {number} [prio] instances with prio >= the refresh limit are skipped
   */
  add(m, ground, sand, prio = 0) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    m.toArray(this.mats, i * 16);
    this.xz[i * 2] = m.elements[12];
    this.xz[i * 2 + 1] = m.elements[14];
    this.prio[i] = prio;
    this.gr[i] = ground;
    this.sd[i * 3] = sand.r;
    this.sd[i * 3 + 1] = sand.g;
    this.sd[i * 3 + 2] = sand.b;
  }
  /** Compact the in-range instances into the GPU buffers. */
  refresh(cx, cz, maxPrio = Infinity) {
    const im = this.mesh.instanceMatrix.array;
    const ga = this.aGround.array;
    const sa = this.aSand.array;
    const c2 = this.cull * this.cull;
    const m2 = this.minD * this.minD;
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.prio[i] >= maxPrio) continue;
      const dx = this.xz[i * 2] - cx;
      const dz = this.xz[i * 2 + 1] - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= c2 || d2 < m2) continue;
      for (let e = 0; e < 16; e++) im[k * 16 + e] = this.mats[i * 16 + e];
      ga[k] = this.gr[i];
      sa[k * 3] = this.sd[i * 3];
      sa[k * 3 + 1] = this.sd[i * 3 + 1];
      sa[k * 3 + 2] = this.sd[i * 3 + 2];
      k++;
    }
    this.mesh.count = k;
    this.mesh.visible = k > 0;
    if (k) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.aGround.needsUpdate = true;
      this.aSand.needsUpdate = true;
      this.mesh.computeBoundingSphere();
      // Room for sway.
      this.mesh.boundingSphere.radius += 1;
    }
  }
}

// ---------------------------------------------------------------------------------------
// Water

const WATER_VERT = /* glsl */ `
uniform mat4 uTexMat;
varying vec3 vWPos;
varying vec2 vUvW;
varying vec4 vReflUv;
#include <fog_pars_vertex>
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vWPos = wp.xyz;
	vUvW = uv;
	vReflUv = uTexMat * vec4( position, 1.0 );
	vec4 mvPosition = viewMatrix * wp;
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;

const WATER_FRAG = /* glsl */ `
uniform sampler2D uDepth;
uniform sampler2D uRippleN;
uniform sampler2D uRefl;
uniform float uReflOn;
uniform vec2 uReflTexel;
uniform float uTime;
uniform float uRipple;
uniform vec2 uWind;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uAmbient;
uniform vec3 uLand;
uniform vec4 uWader;
uniform vec2 uWSize;
uniform float uHQ;
varying vec3 vWPos;
varying vec2 vUvW;
varying vec4 vReflUv;
#include <fog_pars_fragment>
${OASIS_WATER_PARS}
void main() {
	float depth = texture2D( uDepth, vUvW ).r * 10.0 - 2.0;
	if ( depth < 0.0 ) discard;
	vec2 p = vWPos.xz;
	float dist = length( cameraPosition - vWPos );
	// v2-props W1.1: the ripples never fade below about half (a still pond is not a mirror).
	float fade = mix( 1.0, 0.55, smoothstep( 40.0, 500.0, dist ) );
	vec3 n1 = texture2D( uRippleN, p * 0.11 + uWind * uTime * 0.02 ).xzy * 2.0 - 1.0;
	vec3 n2 = texture2D( uRippleN, p * 0.37 - uWind.yx * uTime * 0.035 ).xzy * 2.0 - 1.0;
	vec3 n3 = texture2D( uRippleN, p * 1.3 + vec2( uTime * 0.05, -uTime * 0.04 ) ).xzy * 2.0 - 1.0;
	vec2 slope = uRipple * fade * vec2( n1.x + 0.5 * n2.x + 0.25 * n3.x * ( 1.0 - fade ), n1.z + 0.5 * n2.z + 0.25 * n3.z * ( 1.0 - fade ) );
	slope *= owRuffle( p, uTime, uWind ); // look-props P6: ruffled and smooth patches
	// Rings spreading from a wading body.
	vec2 wd = p - uWader.xy;
	float wr = length( wd );
	float ring = sin( ( wr - uTime * 1.1 ) * 9.0 ) * exp( -wr * 0.9 ) * uWader.z * smoothstep( 0.25, 0.6, wr );
	slope += ( wd / max( wr, 1e-3 ) ) * ring * 0.22;
	vec3 n = normalize( vec3( slope.x, 1.0, slope.y ) );
	vec3 V = normalize( cameraPosition - vWPos );
	vec3 R = reflect( -V, n );
	R.y = abs( R.y );
	// v2-props W1.1: Fresnel from the rippled normal, capped (grazing water still shows depth).
	float F = min( 0.02 + 0.98 * pow( 1.0 - max( dot( n, V ), 0.0 ), 5.0 ), 0.72 );
	vec3 sky = mix( uHorizon, uZenith, 0.4 + 0.6 * pow( max( R.y, 0.0 ), 0.45 ) );
	// The basin walls and far shore fill the lowest reflected band.
	vec3 land = uLand * ( uSunColor * max( uSunDir.y, 0.04 ) * 0.5 + uAmbient * 0.35 );
	land = mix( land, uHorizon * 0.8, 0.35 );
	sky = mix( land, sky, smoothstep( 0.0, 0.07, R.y ) );
	// Reflection target: three taps stacked vertically (v2-props W1.1: reflections of
	// uprights smear into vertical streaks on moving water, not into a box blur).
	vec2 ruv = vReflUv.xy / vReflUv.w + n.xz * 0.06;
	float rs = 1.5 + 6.0 * length( slope );
	vec4 refl = texture2D( uRefl, ruv ) * 0.5;
	refl += texture2D( uRefl, ruv + vec2( 0.0, uReflTexel.y ) * rs ) * 0.25;
	refl += texture2D( uRefl, ruv - vec2( 0.0, uReflTexel.y ) * rs ) * 0.25;
	refl *= uReflOn;
	sky = mix( sky, refl.rgb / max( refl.a, 1e-3 ), clamp( refl.a * 1.15, 0.0, 1.0 ) );
	// v2-props W1.2: the body colour by the length of the view path through the water,
	// with absorption per metre (red first) and a grey-green in-scatter: clear over pale
	// sand in the shallows, green-gold, teal, then dark blue-green. The bed (sand ripples,
	// stones, silt) is drawn here, refracted by the ripples on Medium and up.
	float depthB = depth;
	if ( uHQ > 0.5 ) depthB = max( texture2D( uDepth, vUvW + n.xz * depth * 0.12 / uWSize ).r * 10.0 - 2.0, 0.0 );
	float path = depthB / max( V.y, 0.15 );
	vec3 lightC = uSunColor * max( uSunDir.y, 0.04 ) * 0.24 + uAmbient * 0.16;
	vec3 body = owBody( depthB, path, p, uLand, lightC );
	float glint = pow( max( dot( R, uSunDir ), 0.0 ), 600.0 ) * 4.0 * mix( 0.35, 1.0, owRuffleMask( p, uTime, uWind ) )
		+ pow( max( dot( R, uSunDir ), 0.0 ), 60.0 ) * 0.08 * owRuffleMask( p, uTime, uWind );
	vec3 spec = sky * F + uSunColor * glint * ( 1.0 - refl.a * 0.9 );
	// Meniscus: a 1-2 cm line at the very edge, bright only toward the sun.
	float lap = smoothstep( 0.0, 0.006, depth ) * ( 1.0 - smoothstep( 0.01, 0.022, depth + 0.006 * n1.x ) );
	spec += uSunColor * max( uSunDir.y, 0.05 ) * 0.25 * lap * pow( max( dot( R, uSunDir ), 0.0 ), 4.0 );
	vec3 col = body * ( 1.0 - F ) + spec;
	// W1.4: soft shoreline, alpha by depth from 0 at 1 cm to full at 12 cm, the threshold
	// broken by a 0.4 m noise (the terrain's own wet sand shows through the first few cm).
	float edgeN = owN( p * 2.5 ) - 0.5;
	float a = smoothstep( 0.0, 0.12, depth + 0.03 * edgeN - 0.01 );
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/** Planar reflection of layer-1 objects (palms, reeds) into a small HDR target. */
function createReflection(renderer, scene, size, level) {
  const target = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, samples: 0 });
  const cam = new THREE.PerspectiveCamera();
  cam.layers.set(CONV.REFLECT_LAYER);
  const texMat = new THREE.Matrix4();
  const normal = new THREE.Vector3(0, 1, 0);
  const planePt = new THREE.Vector3(0, level, 0);
  const camPos = new THREE.Vector3();
  const view = new THREE.Vector3();
  const rot = new THREE.Matrix4();
  const look = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  const clearColor = new THREE.Color();
  return {
    target,
    texMat,
    /** @param {number} s new size in pixels */
    resize(s) {
      if (target.width !== s) target.setSize(s, s);
    },
    /**
     * @param {THREE.Camera} camera
     * @param {THREE.Object3D} water
     */
    render(camera, water) {
      camPos.setFromMatrixPosition(camera.matrixWorld);
      planePt.set(camPos.x, water.position.y, camPos.z);
      view.subVectors(planePt, camPos);
      if (view.dot(normal) > 0) return false;
      view.reflect(normal).negate().add(planePt);
      rot.extractRotation(camera.matrixWorld);
      look.set(0, 0, -1).applyMatrix4(rot).add(camPos);
      tgt.subVectors(planePt, look).reflect(normal).negate().add(planePt);
      cam.position.copy(view);
      cam.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
      cam.lookAt(tgt);
      // Same lens as the main camera. No oblique near plane: only palms and reeds (all above
      // the water) are drawn, and the renderer may run a reversed depth buffer.
      cam.fov = camera.fov;
      cam.aspect = camera.aspect;
      cam.far = camera.far;
      cam.near = camera.near;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      texMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      texMat.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse).multiply(water.matrixWorld);
      const prevTarget = renderer.getRenderTarget();
      const prevShadow = renderer.shadowMap.autoUpdate;
      const prevXr = renderer.xr.enabled;
      renderer.getClearColor(clearColor);
      const prevAlpha = renderer.getClearAlpha();
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, cam);
      renderer.setClearColor(clearColor, prevAlpha);
      renderer.xr.enabled = prevXr;
      renderer.shadowMap.autoUpdate = prevShadow;
      renderer.setRenderTarget(prevTarget);
      return true;
    },
    dispose() {
      target.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------
// Far shadows of the Ribs

/**
 * Ground-hugging shadow strips of each rib, projected along the sun onto the terrain and
 * multiplied over it. They fade in where the camera-following shadow map ends, so distant
 * skeletons still throw their long curved shadows across the dunes.
 */
const FARSHADOW_VERT = /* glsl */ `
attribute float aW;
uniform vec3 uCenter;
uniform float uNear;
uniform float uStrength;
varying float vA;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	float d = length( wp.xz - uCenter.xz );
	vec3 toCam = cameraPosition - wp.xyz;
	float dc = length( toCam );
	// Pulled slightly toward the camera so coarse far terrain never swallows the strip.
	wp.xyz += toCam / max( dc, 1.0 ) * min( dc * 0.006, 2.5 );
	vA = aW * uStrength * smoothstep( uNear * 0.72, uNear * 0.95, d ) * exp( -dc / 2600.0 );
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FARSHADOW_FRAG = /* glsl */ `
uniform vec3 uTint;
varying float vA;
void main() {
	gl_FragColor = vec4( mix( vec3( 1.0 ), uTint, clamp( vA, 0.0, 1.0 ) ), 1.0 );
}
`;

/** Samples per rib along its curve (above the sand). */
const FS_SAMPLES = 22;

// ---------------------------------------------------------------------------------------
// The system

/**
 * Regional set dressing system (landmark layer).
 * @param {import('../main.js').Ctx} ctx
 */
export function createDressingSystem(ctx) {
  const { scene, camera, renderer, world } = ctx;
  const qName = () => ctx.quality.preset ?? ctx.quality.level ?? 'medium';
  const budget = () => BUDGET[qName()] ?? BUDGET.medium;

  const root = new THREE.Group();
  root.name = 'dressing';
  scene.add(root);

  const shared = createSharedUniforms();
  /** Terrain sand albedo (linear) at (x, z). */
  const sandOf = (x, z, out) => sandAlbedoAt(sampleTerrain, x, z, out);
  const sandArrAt = (x, z) => {
    const c = sandOf(x, z, { r: 0, g: 0, b: 0 });
    return [c.r, c.g, c.b];
  };
  const wind = { x: PREVAILING_WIND.x, z: PREVAILING_WIND.z };

  // Textures (filled by the first jobs).
  const tex = {
    boneA: dataTexture(512, true, 0.25),
    boneN: dataTexture(512, false, 0.25),
    stoneA: dataTexture(512, true, 0.45),
    stoneN: dataTexture(512, false, 0.45),
    woodA: dataTexture(256, true, 0.7),
    woodN: dataTexture(256, false, 0.7),
    barkA: dataTexture(256, true, 1),
    barkN: dataTexture(256, false, 1),
    ripple: dataTexture(256, false),
    leaf: makeLeafTexture(),
    cloth: makeClothTexture(),
  };
  const maxAniso = renderer.capabilities.getMaxAnisotropy?.() ?? 8;
  for (const t of Object.values(tex)) t.anisotropy = Math.min(8, maxAniso);
  const mats = createMaterials(tex, shared);
  // Integration (wp/sand): dressing beyond the sun's cascades falls into the baked far terrain
  // shadow, measured from each piece's (instance's) origin on the sand; the drift mounds are
  // ground. The Ribs' bone keeps only the cascades: one mesh per skeleton with its origin at
  // y = 0 would read a crest's shadow over the whole arch.
  const terrainFar = /** @type {any} */ (world).farShadow;
  if (terrainFar) {
    terrainFar.install(mats.mound);
    for (const k of ['bale', 'stone', 'cairn', 'wood', 'clay', 'canvas', 'rag', 'trunk', 'frond', 'reed']) {
      if (mats[k]) terrainFar.install(mats[k], { lift: 'origin' });
    }
  }
  /** Clear-air fog keep of the bone materials, restored toward 1 (fully fogged) in storms. */
  const fogKeepBase = new Map();
  for (const mat of [mats.bone, mats.boneFar]) {
    const u = mat?.userData?.swUniforms?.uFogKeep;
    if (u) fogKeepBase.set(u, u.value);
  }

  /**
   * @type {Array<{group: THREE.Object3D, x: number, z: number, cull: number, lods?: THREE.Object3D[], lodKey?: string}>}
   */
  const sites = [];
  /** @type {Array<{pool: InstancePool, kind: string, band?: 'near'|'far', debris?: boolean}>} */
  const pools = [];
  const colliders = { list: /** @type {Array<{x: number, z: number, r: number, h: number}>} */ ([]), grid: new Map() };
  const state = { ready: false, layout: null, landmarks: [], water: null, reflection: null, reflLights: null, reflectOn: false, shoreMat: null };
  /** @type {Array<{s: any, mesh: THREE.Mesh, pos: Float32Array, w: Float32Array, sun: THREE.Vector3, busy: boolean}>} */
  const farShadows = [];
  const farShadowU = {
    uCenter: { value: new THREE.Vector3() },
    uNear: { value: 140 },
    uStrength: { value: 0 },
    uTint: { value: new THREE.Color(0.42, 0.45, 0.6) },
  };
  let readyResolve;
  const whenReady = new Promise((res) => (readyResolve = res));

  /** The buildings (structures/index.js), once the layout is known. @type {ReturnType<typeof createStructures> | null} */
  let structures = null;

  // --- Jobs ---------------------------------------------------------------------------
  const jobs = [];
  jobs.push(
    (function* textures() {
      yield* genBone(512, tex.boneA.image.data, tex.boneN.image.data);
      tex.boneA.needsUpdate = tex.boneN.needsUpdate = true;
      yield* genStone(512, tex.stoneA.image.data, tex.stoneN.image.data);
      tex.stoneA.needsUpdate = tex.stoneN.needsUpdate = true;
      yield* genWood(256, tex.woodA.image.data, tex.woodN.image.data);
      tex.woodA.needsUpdate = tex.woodN.needsUpdate = true;
      yield* genBark(256, tex.barkA.image.data, tex.barkN.image.data);
      tex.barkA.needsUpdate = tex.barkN.needsUpdate = true;
      yield* genRipple(256, tex.ripple.image.data);
      tex.ripple.needsUpdate = true;
    })(),
  );
  jobs.push(
    (function* build() {
      const beacons = world.beaconSites ?? ctx.state.objectives.beacons;
      // main.js precomputes the same layout (scatter exclusions need it before the rocks plan).
      const layout = world.dressingLayout ?? (yield* layoutGenerator(world, { seed: world.seed, beacons, camp: { x: 0, z: 0 }, waterLevel: world.waterLevel ?? WATER_LEVEL }));
      state.layout = layout;
      state.landmarks = landmarksOf(layout);
      for (const c of collidersOf(layout)) addCollider(c);
      if (layout.structures?.length) structures = createStructures(ctx, { sites: layout.structures, root, sandAt: sandArrAt, discs: ruinDiscs(layout, beacons), cliff: {
        routes: routesOf({ x: 0, z: 0 }, beacons), legs: legsOf({ x: 0, z: 0 }, beacons), beacons, avoid: state.landmarks, seed: world.seed,
        // The rocks decide where the settlement stands, so it joins the list late.
        onPlan: (s) => state.landmarks.push({ type: 'dwelling', symbol: 'dwelling', x: s.x, z: s.z, r: s.r, yaw: s.yaw, seed: s.seed }),
      } });
      // Landmarks and obstacles are final from here on (meshes follow).
      ctx.events?.emit?.('dressing:ready', { landmarks: state.landmarks });
      readyResolve(state.landmarks);
      for (const s of layout.skeletons) yield* buildSkeleton(s);
      yield* buildRuins(layout.ruins);
      if (structures) yield* structures.jobs();
      yield* buildCairns(layout.cairns);
      for (const w of layout.wrecks) yield* buildWreck(w);
      if (layout.oasis) yield* buildOasis(layout.oasis);
      state.ready = true;
      lastRefresh.set(1e9, 0, 1e9);
    })(),
  );

  function runJobs(ms) {
    const t0 = performance.now();
    while (jobs.length && performance.now() - t0 < ms) {
      if (jobs[0].next().done) jobs.shift();
    }
  }

  /** Register a collider; grid cells cover the circle plus the player radius. */
  function addCollider(c) {
    const i = colliders.list.length;
    colliders.list.push(c);
    const R = c.r + PLAYER_R;
    const x0 = Math.floor((c.x - R) / 32);
    const x1 = Math.floor((c.x + R) / 32);
    const z0 = Math.floor((c.z - R) / 32);
    const z1 = Math.floor((c.z + R) / 32);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const k = gx * 100003 + gz;
        let cell = colliders.grid.get(k);
        if (!cell) colliders.grid.set(k, (cell = []));
        cell.push(i);
      }
    }
  }

  const sandTmp = { r: 0, g: 0, b: 0 };
  const p3 = { x: 0, y: 0, z: 0 };

  /** A drift-mound mesh from a builder (normals recomputed), or null. */
  function moundMesh(b, x, z) {
    if (!b.count) return null;
    const g = b.build();
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, mats.mound);
    mesh.receiveShadow = true;
    mesh.position.set(x, 0, z);
    return mesh;
  }

  // --- Skeletons ------------------------------------------------------------------------
  /** Curve parameters for a rib's rings: dense in the lowest metres above the sand on LOD0. */
  function ribParams(rib, tEnd, lod) {
    const ts = [0];
    if (lod) {
      const n = 22;
      for (let i = 1; i <= n; i++) ts.push((i / n) * tEnd);
      return ts;
    }
    const prev = { x: 0, y: 0, z: 0 };
    ribPoint(rib, 0, prev);
    let acc = 0;
    for (let t = 0.002; t < tEnd; t += 0.002) {
      ribPoint(rib, t, p3);
      acc += Math.hypot(p3.x - prev.x, p3.y - prev.y, p3.z - prev.z);
      prev.x = p3.x;
      prev.y = p3.y;
      prev.z = p3.z;
      const h = p3.y - rib.footY;
      const step = h < 0 ? 1.6 : h < 11 ? 0.45 : h < 20 ? 1.2 : 2.3;
      if (acc >= step) {
        ts.push(t);
        acc = 0;
      }
    }
    if (tEnd - ts[ts.length - 1] < 0.004) ts.pop();
    ts.push(tEnd);
    return ts;
  }

  function* buildSkeleton(s) {
    const sandArr = sandArrAt(s.x, s.z);
    sandOf(s.x, s.z, sandTmp);
    const lods = [];
    const sec = [0, 0];
    for (const lod of [0, 1]) {
      const b = new GeoBuilder({ aGround: 1, aSand: 3 });
      const mb = new GeoBuilder({ color: 3 });
      const radSegs = lod ? 10 : 28;
      const ref = new THREE.Vector3(s.ribs[0].dx, 0, s.ribs[0].dz);
      for (const rib of s.ribs) {
        const seed = rib.seed;
        const rr = mulberry32(seed ^ 0x51ab);
        const tEnd = rib.broken || 1;
        const tS = ribSandT(rib);
        const ts = ribParams(rib, tEnd, lod);
        const bend = (rr() - 0.5) * 0.06 * rib.H;
        const ox = -rib.dz * rib.side;
        const oz = rib.dx * rib.side;
        const pts = ts.map((t) => {
          ribPoint(rib, t, p3);
          const w = Math.sin(Math.PI * t) * bend;
          return new THREE.Vector3(p3.x - s.x + rib.dx * w, p3.y, p3.z - s.z + rib.dz * w);
        });
        const splits = [Math.floor(rr() * radSegs), rr() < 0.6 ? Math.floor(rr() * radSegs) : -1];
        const splitTop = tS + 0.1 + rr() * 0.25;
        const rad = (i, th) => {
          const t = ts[i];
          ribSection(t, sec);
          let ra = sec[0];
          let rb = sec[1];
          // A knuckled head where the rib leaves the sand.
          const kn = 1 + 0.3 * Math.exp(-(((t - tS - 0.025) / 0.035) ** 2));
          ra *= kn;
          rb *= kn;
          if (!rib.broken && t > 0.94) {
            const f = Math.sqrt(Math.max(0.0025, 1 - Math.pow((t - 0.94) / 0.06, 2)));
            ra *= f;
            rb *= f;
          }
          const keel = 1 + 0.12 * Math.pow(Math.max(0, Math.sin(th)), 8);
          return [ra, rb * keel];
        };
        const tube = sweepTube(b, pts, ref, rad, radSegs, {
          uScale: 1,
          vTiles: 8,
          displace: (p, n, i, j) => {
            const t = ts[i];
            const wx = p.x + s.x;
            const wz = p.z + s.z;
            const y = p.y;
            const hS = y - rib.footY;
            const amp = 0.55 + 0.45 * (1 - t);
            let d = 0.55 * fbm3(wx * 0.03, y * 0.03, wz * 0.03, 2, seed);
            // A groove down the inner face (toward the nave).
            const inner = -(n.x * ox + n.z * oz);
            d -= 0.5 * smoothstep(0.5, 0.9, inner) * (1 - smoothstep(0.75, 0.95, t));
            if (!lod) {
              // Chips and spalls with crisp edges, cut into the silhouette.
              d -= 0.65 * smoothstep(0.2, 0.3, fbm3(wx * 0.2, y * 0.2, wz * 0.2, 2, seed + 2));
              // Exfoliation ledges low down: stepped shells of weathered bone.
              if (hS < 14) {
                const e = fbm3(wx * 0.1, y * 0.45, wz * 0.1, 2, seed + 3);
                d += 0.3 * (Math.floor((e + 1) * 2.5) / 2.5 - 1) * (1 - smoothstep(8, 14, hS));
              }
              // One or two deep splits running up from the sand.
              const jj = j % radSegs;
              if ((jj === splits[0] || jj === splits[1]) && t > tS - 0.02 && t < splitTop) d -= 0.9 * Math.sin(Math.PI * (t - tS + 0.02) / (splitTop - tS + 0.02));
              d += 0.07 * fbm3(wx * 1.1, y * 1.1, wz * 1.1, 2, seed + 1);
            }
            p.addScaledVector(n, d * amp);
            if (rib.broken && i === pts.length - 1 && j % radSegs !== 0) p.addScaledVector(_t.subVectors(pts[i], pts[i - 1]).normalize(), (rr() - 0.4) * 1.6);
          },
          extra: (i, j, p) => ({ aGround: [p.y < rib.footY + 5 ? world.heightAt(p.x + s.x, p.z + s.z) : rib.footY], aSand: sandArr }),
        });
        const endPt = pts[pts.length - 1];
        const prevPt = pts[pts.length - 2];
        const apex = endPt.clone().addScaledVector(_t.subVectors(endPt, prevPt).normalize(), rib.broken ? -0.3 : 0.05);
        capTube(b, tube, apex, true, { aGround: [rib.footY], aSand: sandArr });
        if (rib.broken && rib.fallenPath) {
          // The fallen remainder lies flat outside the nave, a third buried.
          const fpath = rib.fallenPath;
          const fp = fpath.map((q) => new THREE.Vector3(q.x - s.x, q.y, q.z - s.z));
          const perp = new THREE.Vector3(-Math.sin(rib.fallYaw), 0, Math.cos(rib.fallYaw));
          const ft = sweepTube(b, fp, perp, (i) => [fpath[i].r, fpath[i].rt], radSegs, {
            uScale: 1,
            vTiles: 8,
            displace: (p, nn) => {
              const wx = p.x + s.x;
              const wz = p.z + s.z;
              let d = 0.35 * fbm3(wx * 0.05, p.y * 0.05, wz * 0.05, 2, seed + 5);
              if (!lod) d -= 0.5 * smoothstep(0.2, 0.3, fbm3(wx * 0.2, p.y * 0.2, wz * 0.2, 2, seed + 6));
              p.addScaledVector(nn, d);
            },
            extra: (i, j, p) => ({ aGround: [world.heightAt(p.x + s.x, p.z + s.z)], aSand: sandArr }),
          });
          capTube(b, ft, fp[0].clone().addScaledVector(_t.subVectors(fp[0], fp[1]).normalize(), 0.6), false, { aGround: [fp[0].y], aSand: sandArr });
          capTube(b, ft, fp[fp.length - 1].clone(), true, { aGround: [fp[fp.length - 1].y], aSand: sandArr });
          if (!lod) {
            for (let k = 2; k < fpath.length - 1; k += 3) {
              const q = fpath[k];
              addMound(mb, world.heightAt, q.x, q.z, q.r * 1.15, q.rt * 2.2, q.rt * 0.9, 0.9, wind, s.x, s.z, sandTmp, seed + k);
            }
          }
        }
        if (!lod) {
          // A drift skirt heaped against the foot.
          ribPoint(rib, tS, p3);
          ribSection(tS, sec);
          addMound(mb, world.heightAt, p3.x, p3.z, sec[0] * 1.6, sec[1] * 2.4, 1.3, 1.1, wind, s.x, s.z, sandTmp, seed + 9);
        }
        yield;
      }
      const m = new THREE.Matrix4();
      for (const v of s.vertebrae) {
        const spineH = vertebraHeight(v);
        const g = vertebraGeometry(v.seed, spineH, lod);
        const gy = world.heightAt(v.x, v.z);
        m.compose(new THREE.Vector3(v.x - s.x, gy - 0.6, v.z - s.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -v.yaw, v.roll * 0.3, 'YXZ')), new THREE.Vector3(1, 1, 1));
        b.append(g, m, { aGround: [gy], aSand: sandArr });
        g.dispose();
        if (!lod) addMound(mb, world.heightAt, v.x, v.z, 3.2, 2.4, 0.9, 1, wind, s.x, s.z, sandTmp, v.seed);
        yield;
      }
      const grp = new THREE.Group();
      const mesh = new THREE.Mesh(b.build(), lod ? mats.boneFar : mats.bone);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.set(s.x, 0, s.z);
      grp.add(mesh);
      const mm = moundMesh(mb, s.x, s.z);
      if (mm) grp.add(mm);
      grp.traverse((o) => {
        o.matrixAutoUpdate = false;
        o.updateMatrix();
      });
      lods.push(grp);
      yield;
    }
    const group = new THREE.Group();
    group.name = 'skeleton';
    group.add(...lods);
    root.add(group);
    sites.push({ group, x: s.x, z: s.z, cull: CULL.skeleton, lods, lodKey: 'ribsLod0' });
    buildFarShadow(s);
  }

  /** Allocate the far-shadow strip mesh of a skeleton; its vertices are filled by a job. */
  function buildFarShadow(s) {
    const nr = s.ribs.length;
    const nv = nr * FS_SAMPLES * 3;
    const pos = new Float32Array(nv * 3);
    const w = new Float32Array(nv);
    const idx = [];
    for (let r = 0; r < nr; r++) {
      for (let i = 0; i < FS_SAMPLES; i++) {
        const v = (r * FS_SAMPLES + i) * 3;
        w[v + 1] = 1;
        if (i < FS_SAMPLES - 1) {
          for (let c = 0; c < 2; c++) {
            const a = v + c;
            const bb = v + 3 + c;
            idx.push(a, bb, a + 1, a + 1, bb, bb + 1);
          }
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aW', new THREE.BufferAttribute(w, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      name: 'dressing-far-shadow',
      uniforms: farShadowU,
      vertexShader: FARSHADOW_VERT,
      fragmentShader: FARSHADOW_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'dressing-far-shadow';
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = -1;
    root.add(mesh);
    farShadows.push({ s, mesh, pos, w, sun: new THREE.Vector3(0, -1, 0), busy: false });
  }

  /** Project each rib's centre line along the sun onto the terrain (time-sliced). */
  function* fillFarShadow(fs, sun) {
    const s = fs.s;
    const L = { x: -sun.x, y: -sun.y, z: -sun.z };
    const hl = Math.hypot(L.x, L.z) || 1;
    const px = -L.z / hl;
    const pz = L.x / hl;
    const sec = [0, 0];
    const maxK = 1400 / Math.max(hl, 0.05);
    for (let r = 0; r < s.ribs.length; r++) {
      const rib = s.ribs[r];
      const tS = ribSandT(rib);
      const tEnd = rib.broken || 1;
      const ox = -rib.dz * rib.side;
      const oz = rib.dx * rib.side;
      // Width across the shadow: the blade's broad axis lies along the spine.
      const across = Math.abs(rib.dx * px + rib.dz * pz);
      const acrossN = Math.abs(ox * px + oz * pz);
      for (let i = 0; i < FS_SAMPLES; i++) {
        const t = tS + ((tEnd - tS) * i) / (FS_SAMPLES - 1);
        ribPoint(rib, t, p3);
        ribSection(t, sec);
        let g = world.heightAt(p3.x, p3.z);
        let k = 0;
        for (let it = 0; it < 4; it++) {
          k = Math.min(maxK, Math.max(0, (p3.y - g) / Math.max(-L.y, 0.02)));
          g = world.heightAt(p3.x + L.x * k, p3.z + L.z * k);
        }
        const qx = p3.x + L.x * k;
        const qz = p3.z + L.z * k;
        const taper = i === FS_SAMPLES - 1 && !rib.broken ? 0.3 : 1;
        const half = (sec[0] * across + sec[1] * acrossN) * 0.92 * taper + k * 0.0047 + 0.6;
        const v = (r * FS_SAMPLES + i) * 3;
        for (let c = 0; c < 3; c++) {
          const o = (c - 1) * half;
          const x = qx + px * o;
          const z = qz + pz * o;
          fs.pos[(v + c) * 3] = x - s.x;
          fs.pos[(v + c) * 3 + 1] = (c === 1 ? g : world.heightAt(x, z)) + 0.15;
          fs.pos[(v + c) * 3 + 2] = z - s.z;
        }
      }
      if (r % 3 === 2) yield;
    }
    const g = fs.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    fs.mesh.position.set(s.x, 0, s.z);
    fs.mesh.updateMatrixWorld();
    fs.sun.copy(sun);
    fs.busy = false;
    fs.ok = true;
  }

  function updateFarShadows(cx, cz) {
    const sun = world.sunDir;
    const up = sun.y;
    farShadowU.uStrength.value = 0.8 * smoothstep(0.03, 0.12, up) * (1 - 0.6 * (ctx.world.storm ?? 0));
    farShadowU.uNear.value = ctx.quality.shadowRange ?? 140;
    const P = ctx.state.player?.position ?? camera.position;
    farShadowU.uCenter.value.set(P.x, 0, P.z);
    for (const fs of farShadows) {
      const d = Math.hypot(fs.s.x - cx, fs.s.z - cz);
      fs.mesh.visible = !!fs.ok && up > 0.03 && d < 3200 + fs.s.length / 2;
      if (fs.busy || up <= 0.03 || d > 3600 + fs.s.length / 2) continue;
      if (!fs.ok || fs.sun.angleTo(sun) > 0.006) {
        fs.busy = true;
        jobs.push(fillFarShadow(fs, sun.clone()));
      }
    }
  }

  // --- Ruins ----------------------------------------------------------------------------
  function* buildRuins(ruins) {
    // Full-detail and far (low) shapes per piece type and variant.
    const near = [[columnDrum(11), columnDrum(12), columnDrum(17, 0, 0.3), columnDrum(23, 0, 0.45), columnDrum(29, 0, 0.18)], [capital(13), capital(19), capital(27)]];
    yield;
    near.push([erodedBlock(BLOCK_L, BLOCK_H, BLOCK_H, 21, 0.07), erodedBlock(BLOCK_L, BLOCK_H, BLOCK_H, 22, 0.09), erodedBlock(BLOCK_L, BLOCK_H, BLOCK_H, 23, 0.06)]);
    yield;
    near.push([erodedBlock(0.95, 0.6, 0.55, 31, 0.06, 0.22), erodedBlock(0.95, 0.6, 0.55, 32, 0.08, 0.22)]);
    yield;
    const far = [[columnDrum(11, 1), columnDrum(12, 1), columnDrum(17, 1, 0.3), columnDrum(23, 1, 0.45), columnDrum(29, 1, 0.18)], [capital(13, 1), capital(19, 1), capital(27, 1)], [0, 1, 2].map(() => lowBlock(BLOCK_L, BLOCK_H, BLOCK_H)), [0, 1].map(() => lowBlock(0.95, 0.6, 0.55, 0.22))];
    // Masonry layers of the structures kit: dressed drums and blocks, wind-eaten voussoirs.
    const layers = [LAYER.CLAW, LAYER.RUBBED, LAYER.CHISEL, LAYER.EATEN];
    for (const set of [near, far]) set.forEach((list, t) => list.forEach((g, v) => masonAttributes(g, v % 3 === 2 ? LAYER.EATEN : layers[t])));
    /** Shape of a piece: most as planned, the rest broken ones. */
    const shapeOf = (p, i) => {
      const h = hash32(i, p.t, Math.round(p.x * 10), 5) / 4294967296;
      if (p.t === PIECE.DRUM) return h < (p.fallen ? 0.45 : 0.72) ? p.v % 2 : 2 + (Math.floor(h * 97) % 3);
      if (p.t === PIECE.CAPITAL) return Math.floor(h * 3);
      return p.v % near[p.t].length;
    };
    const m = new THREE.Matrix4();
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    for (const r of ruins) {
      // One set of pools per site: frustum culling works per site, debris drops out early.
      const counts = new Map();
      const keys = r.pieces.map((p, i) => `${p.fallen ? 1 : 0}:${p.t}:${shapeOf(p, i)}`);
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
      // Sand first: the pieces read how deep they stand in it.
      const y0 = world.heightAt(r.x, r.z);
      const stamps = [];
      for (const c of r.colliders) stamps.push({ x: c.x - r.x, z: c.z - r.z, r: c.r, h: Math.min(3.2, c.h) });
      for (const p of r.pieces) if (p.fallen) stamps.push({ x: p.x - r.x, z: p.z - r.z, r: 0.35, h: 0.5 });
      const sand = structures ? yield* structures.drifted({ x: r.x, z: r.z, y: y0, r: r.r + 8, cell: 0.7, stamps, buildings: [] }) : null;
      const stone = structures ? structures.ruinMaterial(r.x, r.z) : mats.stone;
      const byKey = new Map();
      for (const [key, n] of counts) {
        const [fl, t, v] = key.split(':').map(Number);
        const nearPool = new InstancePool(near[t][v], stone, n, CULL.ruin);
        const farPool = new InstancePool(far[t][v], stone, n, fl ? CULL.ruinDebris : CULL.ruin);
        root.add(nearPool.mesh, farPool.mesh);
        pools.push({ pool: nearPool, kind: 'ruin', band: 'near' }, { pool: farPool, kind: 'ruin', band: 'far', debris: !!fl });
        byKey.set(key, [nearPool, farPool]);
      }
      sandOf(r.x, r.z, sandTmp);
      r.pieces.forEach((p, i) => {
        const pair = byKey.get(keys[i]);
        e.set(p.pitch, -p.yaw, p.roll, 'YXZ');
        q.setFromEuler(e);
        // Girth varies a little from piece to piece; heights stay, so stacks still meet.
        const g = p.t === PIECE.BLOCK || p.t === PIECE.DRUM ? 0.94 + 0.12 * (hash32(i, 3, r.seed, 9) / 4294967296) : 1;
        m.compose(pos.set(p.x, p.y, p.z), q, one.set(p.s * (p.t === PIECE.DRUM ? g : 1), p.s, p.s * g));
        const ground = p.ground + (sand ? sand.drift.depth(p.x - r.x, p.z - r.z) : 0);
        pair[0].add(m, ground, sandTmp);
        pair[1].add(m, ground, sandTmp);
      });
      if (sand?.mesh) {
        root.add(sand.mesh);
        sites.push({ group: sand.mesh, x: r.x, z: r.z, cull: 600 });
      }
      yield;
    }
  }

  // --- Cairns ---------------------------------------------------------------------------
  function* buildCairns(cairns) {
    let nStones = 0;
    for (const c of cairns) nStones += c.stones.length;
    const stoneGeos = [0, 1, 2].map((v) => slabStone(0xca1 + v * 97));
    const stonePools = stoneGeos.map((g) => {
      const pool = new InstancePool(g, mats.cairn, Math.max(1, nStones), CULL.cairn);
      root.add(pool.mesh);
      pools.push({ pool, kind: 'cairn' });
      return pool;
    });
    // A torn crimson rag, two tails (1 m by 0.18 m) wedged between the top stones.
    const rb = new GeoBuilder({ aSway: 3 });
    for (const [k, len, z0] of [
      [0, 1.15, -0.05],
      [1, 0.9, 0.06],
    ]) {
      const base = rb.count;
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const ex = { aSway: [t, t * 1.2, k * 1.7] };
        const wdt = 0.18 * (1 - 0.35 * t);
        const z = z0 + (k ? 1 : -1) * t * 0.12;
        rb.vert(t * len, -t * t * 0.25, z - wdt / 2, 0, 1, 0, 0.1 + t * 0.8, 0, ex);
        rb.vert(t * len, -t * t * 0.25, z + wdt / 2, 0, 1, 0, 0.1 + t * 0.8, 0.35, ex);
      }
      for (let i = 0; i < 8; i++) {
        const a = base + i * 2;
        rb.tri(a, a + 1, a + 2);
        rb.tri(a + 1, a + 3, a + 2);
      }
    }
    const ragPool = new InstancePool(rb.build(), mats.rag, Math.max(1, cairns.length), CULL.cairn, { depth: mats.depthCanvas });
    root.add(ragPool.mesh);
    pools.push({ pool: ragPool, kind: 'cairn' });
    const m = new THREE.Matrix4();
    const m2 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    const pos = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const mb = new GeoBuilder({ color: 3 });
    const cairnSites = [];
    for (const c of cairns) {
      sandOf(c.x, c.z, sandTmp);
      for (const st of c.stones) {
        e.set(st.tilt, st.yaw, st.tilt * 0.5, 'YXZ');
        q.setFromEuler(e);
        m.compose(pos.set(st.x, st.y - st.h * 0.5, st.z), q, sc.set(st.w, st.h, st.w));
        stonePools[st.variant].add(m, c.y, sandTmp);
      }
      e.set(0, c.rag.yaw, 0, 'YXZ');
      q.setFromEuler(e);
      m.compose(pos.set(c.rag.x, c.rag.y, c.rag.z), q, sc.set(1, 1, 1));
      m.multiply(m2.makeTranslation(c.rag.r * 0.85, 0, 0));
      ragPool.add(m, c.y, sandTmp);
      // A small sand mound around the bottom slab.
      const w0 = c.stones[0].w;
      addMound(mb, world.heightAt, c.x, c.z, w0 * 0.75, w0 * 0.6, 0.16, 0.9, wind, 0, 0, sandTmp, c.seed);
      cairnSites.push(c);
      if (cairnSites.length % 8 === 0) yield;
    }
    mats.cairn.color.setRGB(0.62, 0.47, 0.36);
    const mm = moundMesh(mb, 0, 0);
    if (mm) {
      mm.frustumCulled = false;
      root.add(mm);
    }
    yield;
  }

  // --- Wrecks ---------------------------------------------------------------------------
  function* buildWreck(w) {
    const group = new THREE.Group();
    group.name = 'wreck';
    sandOf(w.x, w.z, sandTmp);
    const sandArr = [sandTmp.r, sandTmp.g, sandTmp.b];
    const wood = new GeoBuilder({ aGround: 1, aSand: 3 });
    const canvas = new GeoBuilder({ aGround: 1, aSand: 3, aSway: 3 });
    const clay = new GeoBuilder({ aGround: 1, aSand: 3 });
    const bale = new GeoBuilder({ aGround: 1, aSand: 3 });
    const mb = new GeoBuilder({ color: 3 });
    const groundAt = (x, z) => world.heightAt(x + w.x, z + w.z);
    const nrm = { x: 0, y: 1, z: 0 };
    for (const s of w.sledges) {
      const rng = mulberry32(s.seed ^ 0x77);
      // The bed sits about half buried along its length; the prow rises clear of the sand.
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(s.x - w.x, s.ground - 0.26 - (s.bury - 0.4) * 0.5, s.z - w.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(s.roll, -s.yaw, s.pitch, 'YXZ')),
        new THREE.Vector3(1, 1, 1),
      );
      sledgeParts(s.seed, wood, canvas, clay, m, { aGround: [s.ground], aSand: sandArr }, groundAt);
      // Cargo spilled downslope: bales and jars, part buried.
      world.normalAt(s.x, s.z, nrm);
      let dx = nrm.x;
      let dz = nrm.z;
      const dl = Math.hypot(dx, dz);
      if (dl < 0.05) {
        dx = Math.cos(s.yaw + Math.PI / 2);
        dz = Math.sin(s.yaw + Math.PI / 2);
      } else {
        dx /= dl;
        dz /= dl;
      }
      const nb = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < nb; k++) {
        const d = 1.6 + rng() * 3.5;
        const side = (rng() - 0.5) * 5;
        const x = s.x + dx * d - dz * side;
        const z = s.z + dz * d + dx * side;
        const g = world.heightAt(x, z);
        const isJar = rng() < 0.45;
        const geo = isJar ? jarGeometry(s.seed + k * 31, rng() < 0.5) : baleGeometry(s.seed + k * 13);
        const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(isJar ? Math.PI / 2 + (rng() - 0.5) * 0.5 : (rng() - 0.5) * 0.3, rng() * TAU, (rng() - 0.5) * 0.3, 'YXZ'));
        const mm = new THREE.Matrix4().compose(new THREE.Vector3(x - w.x, g + (isJar ? 0.05 : 0.08), z - w.z), rot, new THREE.Vector3(1, 1, 1));
        (isJar ? clay : bale).append(geo, mm, { aGround: [g], aSand: sandArr });
        geo.dispose();
        addMound(mb, world.heightAt, x, z, 0.7, 0.5, 0.22, 1.2, wind, w.x, w.z, sandTmp, s.seed + k);
      }
      // A drift heaped against the windward side and along the hull.
      const cy = Math.cos(s.yaw);
      const sy = Math.sin(s.yaw);
      // Which side of the hull faces the wind: the drift sits against that side.
      const across = -sy * wind.x + cy * wind.z;
      const sx = -sy * Math.sign(across || 1);
      const sz = cy * Math.sign(across || 1);
      for (const o of [-1.8, 1.2]) {
        const x = s.x + cy * o - sx * 1.25;
        const z = s.z + sy * o - sz * 1.25;
        addMound(mb, world.heightAt, x, z, 1.3, 0.75, 0.32 + rng() * 0.12, 0.5, wind, w.x, w.z, sandTmp, s.seed + 40 + Math.round(o * 10));
      }
      yield;
    }
    for (const [b, mat, depth] of [
      [wood, mats.wood, null],
      [canvas, mats.canvas, mats.depthCanvas],
      [clay, mats.clay, null],
      [bale, mats.bale, null],
    ]) {
      if (!b.count) continue;
      // Per-vertex ground under each vertex, so drifts follow the dune surface.
      const g = b.build();
      const pos = g.attributes.position;
      const ga = g.attributes.aGround;
      for (let i = 0; i < pos.count; i++) ga.setX(i, world.heightAt(pos.getX(i) + w.x, pos.getZ(i) + w.z));
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (depth) mesh.customDepthMaterial = depth;
      mesh.position.set(w.x, 0, w.z);
      group.add(mesh);
    }
    const mm = moundMesh(mb, w.x, w.z);
    if (mm) group.add(mm);
    root.add(group);
    sites.push({ group, x: w.x, z: w.z, cull: CULL.wreck });
  }

  // --- Oasis ----------------------------------------------------------------------------
  function* buildOasis(o) {
    // Water.
    const N = o.N;
    // Depth (metres, -2..8) packed in 8 bits: 4 cm steps, filterable everywhere.
    const packed = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) packed[i * 4] = Math.round(((Math.max(-2, Math.min(8, o.depth[i])) + 2) / 10) * 255);
    const depthTex = new THREE.DataTexture(packed, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
    depthTex.minFilter = depthTex.magFilter = THREE.LinearFilter;
    depthTex.needsUpdate = true;
    const w = o.maxX - o.minX;
    const d = o.maxZ - o.minZ;
    const reflSize = budget().reflSize;
    state.reflection = createReflection(renderer, scene, reflSize, o.level);
    const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    Object.assign(uniforms, fogUniforms(), {
      uDepth: { value: depthTex },
      uRippleN: { value: tex.ripple },
      uRefl: { value: state.reflection.target.texture },
      uReflOn: { value: 0 },
      uReflTexel: { value: new THREE.Vector2(1 / reflSize, 1 / reflSize) },
      uTexMat: { value: state.reflection.texMat },
      uTime: { value: 0 },
      uRipple: { value: 0.05 },
      uWind: { value: new THREE.Vector2(1, 0) },
      uSunDir: { value: world.sunDir },
      uSunColor: { value: world.sunColor },
      uZenith: { value: new THREE.Color(0.16, 0.36, 0.82) },
      uHorizon: { value: world.fogColor },
      uAmbient: { value: new THREE.Color(0.5, 0.55, 0.65) },
      uLand: { value: new THREE.Color().setRGB(...sandArrAt(o.x, o.z)) },
      uWader: { value: new THREE.Vector4(0, 0, 0, 0) },
      uWSize: { value: new THREE.Vector2(w, d) }, // v2-props W1.2: metres to depth uv (refraction)
      uHQ: { value: qName() === 'low' ? 0 : 1 },
    });
    const waterMat = new THREE.ShaderMaterial({ name: 'sandwake-water', uniforms, vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, fog: true, transparent: true, depthWrite: true });
    const geo = new THREE.PlaneGeometry(w, d, 1, 1).rotateX(-Math.PI / 2);
    const water = new THREE.Mesh(geo, waterMat);
    water.name = 'dressing-water';
    water.position.set((o.minX + o.minX + w) / 2, o.level, (o.minZ + o.minZ + d) / 2);
    water.renderOrder = 1;
    // Drawn only when the water is in the view frustum, so the reflection pass is skipped too.
    water.onBeforeRender = (r, sc, cam) => {
      const on = state.reflectOn && cam === camera;
      uniforms.uReflOn.value = on && state.reflection.render(cam, water) ? 1 : 0;
    };
    root.add(water);
    state.water = { mesh: water, uniforms, level: o.level };
    sites.push({ group: water, x: water.position.x, z: water.position.z, cull: CULL.water + Math.max(w, d) / 2 });
    yield* buildShore(o);
    // Lights for the reflection pass (main lights are on layer 0 only).
    const rSun = new THREE.DirectionalLight(0xffffff, 1);
    const rHemi = new THREE.HemisphereLight(0x8899bb, 0x886644, 1);
    rSun.layers.set(CONV.REFLECT_LAYER);
    rHemi.layers.set(CONV.REFLECT_LAYER);
    root.add(rSun, rSun.target, rHemi);
    state.reflLights = { rSun, rHemi };
    yield;

    // Palms: full detail near, a light LOD beyond `palmLod`; every palm drawn on every preset.
    const palmPools = [];
    for (let v = 0; v < 3; v++) {
      const pg = palmGeometry(v);
      yield;
      const pf = palmGeometry(v, 1);
      const n = Math.max(1, o.palms.filter((p) => p.variant === v).length);
      const set = [
        [new InstancePool(pg.trunk, mats.trunk, n, CULL.palm, { depth: mats.depthTrunk, reflect: true }), 'near'],
        [new InstancePool(pg.fronds, mats.frond, n, CULL.palm, { depth: mats.depthFrond, reflect: true }), 'near'],
        [new InstancePool(pf.trunk, mats.trunk, n, CULL.palm, { depth: mats.depthTrunk, reflect: true }), 'far'],
        [new InstancePool(pf.fronds, mats.frond, n, CULL.palm, { depth: mats.depthFrond, reflect: true }), 'far'],
      ];
      for (const [pool, band] of set) {
        root.add(pool.mesh);
        pools.push({ pool, kind: 'palm', band });
      }
      palmPools.push(set.map((x) => x[0]));
      yield;
    }
    const litter = [0, 1, 2].map((k) => {
      const pool = new InstancePool(palmLitter(0x1177 + k), mats.frond, o.palms.length, 160, { shadow: false });
      root.add(pool.mesh);
      pools.push({ pool, kind: 'litter' });
      return pool;
    });
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const qy = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const mb = new GeoBuilder({ color: 3 });
    o.palms.forEach((p, i) => {
      sandOf(p.x, p.z, sandTmp);
      axis.set(-Math.sin(p.leanYaw), 0, Math.cos(p.leanYaw));
      q.setFromAxisAngle(axis, p.lean);
      qy.setFromAxisAngle(_c.set(0, 1, 0), p.yaw);
      q.multiply(qy);
      m.compose(pos.set(p.x, p.y - 0.15, p.z), q, sc.set(p.scale, p.scale * (p.stretch ?? 1), p.scale));
      for (const pool of palmPools[p.variant]) pool.add(m, p.y, sandTmp);
      if (p.y > o.level + 0.15) {
        qy.setFromAxisAngle(_c.set(0, 1, 0), p.yaw * 3.1 + i);
        m.compose(pos.set(p.x, world.heightAt(p.x, p.z), p.z), qy, sc.setScalar(p.scale));
        litter[i % 3].add(m, p.y, sandTmp);
      }
    });
    const rm = moundMesh(mb, o.x, o.z);
    if (rm) {
      root.add(rm);
      sites.push({ group: rm, x: o.x, z: o.z, cull: 600 + o.r });
    }
    yield;

    // Reeds.
    const reedPools = [0, 1].map((v) => {
      const pool = new InstancePool(reedCluster(v), mats.reed, Math.max(1, o.reeds.length), CULL.reed, { depth: mats.depthReed, reflect: true });
      root.add(pool.mesh);
      pools.push({ pool, kind: 'reed' });
      return pool;
    });
    o.reeds.forEach((r, i) => {
      sandOf(r.x, r.z, sandTmp);
      q.setFromAxisAngle(_c.set(0, 1, 0), r.yaw);
      m.compose(pos.set(r.x, Math.min(r.y, o.level) - 0.05, r.z), q, sc.setScalar(r.scale));
      reedPools[r.variant].add(m, r.y, sandTmp, i);
    });
    yield;
  }

  /**
   * Damp shore: a terrain-conforming band where the ground is up to about 0.7 m above the
   * water: darker, glossy wet sand (lit, low roughness) fading out with height.
   */
  function* buildShore(o) {
    const G = 2.5;
    const w = o.maxX - o.minX;
    const d = o.maxZ - o.minZ;
    const nx = Math.ceil(w / G) + 1;
    const nz = Math.ceil(d / G) + 1;
    const hs = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) hs[j * nx + i] = world.heightAt(o.minX + i * G, o.minZ + j * G) - o.level;
      if (j % 12 === 11) yield;
    }
    const cx = (o.minX + o.maxX) / 2;
    const cz = (o.minZ + o.maxZ) / 2;
    const b = new GeoBuilder({ color: 4 });
    const ids = new Int32Array(nx * nz).fill(-1);
    const sand = { r: 0, g: 0, b: 0 };
    const vid = (i, j) => {
      const k = j * nx + i;
      if (ids[k] < 0) {
        const h = hs[k];
        const x = o.minX + i * G;
        const z = o.minZ + j * G;
        const reach = 0.5 + 0.3 * vnoise3(x * 0.08, 0, z * 0.08, 77) + 0.1 * vnoise3(x * 0.5, 1, z * 0.5, 78);
        const f = 1 - smoothstep(0, reach, h);
        sandOf(x, z, sand);
        // Wet sand: darker and a little less saturated than the dry albedo.
        const lum = sand.r * 0.3 + sand.g * 0.55 + sand.b * 0.15;
        ids[k] = b.vert(x - cx, h + o.level + 0.04, z - cz, 0, 1, 0, 0, 0, { color: [(sand.r * 0.7 + lum * 0.3) * 0.5, (sand.g * 0.7 + lum * 0.3) * 0.5, (sand.b * 0.7 + lum * 0.3) * 0.5, f * 0.75] });
      }
      return ids[k];
    };
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = hs[j * nx + i];
        const bb = hs[j * nx + i + 1];
        const c = hs[(j + 1) * nx + i];
        const e = hs[(j + 1) * nx + i + 1];
        if (Math.max(a, bb, c, e) < -0.25 || Math.min(a, bb, c, e) > 0.9) continue;
        const v0 = vid(i, j);
        const v1 = vid(i + 1, j);
        const v2 = vid(i, j + 1);
        const v3 = vid(i + 1, j + 1);
        b.tri(v0, v2, v1);
        b.tri(v1, v2, v3);
      }
      if (j % 24 === 23) yield;
    }
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      roughness: 0.32,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    // v2-props W1.5: three wet zones (saturated and glossy at the water, damp, drying in
    // mottled patches), the outer edge broken by 0.5-3 m noise and every edge fading to 0,
    // so there is no traceable line on the sand and no dark stroke at the waterline.
    const shoreU = { uShoreLevel: { value: o.level } };
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shoreU);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vShW;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvShW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vShW;
uniform float uShoreLevel;
float shH( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float shN( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( shH( i ), shH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( shH( i + vec2( 0.0, 1.0 ) ), shH( i + 1.0 ), u.x ), u.y );
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
float shWet = clamp( vColor.a / 0.75, 0.0, 1.0 );
float shNz = shN( vShW.xz / 3.0 ) * 0.55 + shN( vShW.xz / 0.8 + 7.3 ) * 0.3 + shN( vShW.xz / 0.25 + 2.1 ) * 0.15;
float shE = 0.05 + 0.45 * shNz;
float shHgt = vShW.y - uShoreLevel - 0.04;
float shSat = smoothstep( 0.72, 0.9, shWet + 0.15 * ( shNz - 0.5 ) );
float shDry = 1.0 - smoothstep( 0.2, 0.5, shWet + 0.2 * ( shN( vShW.xz / 0.45 ) - 0.5 ) );
float shA = smoothstep( shE, shE + 0.4, shWet ) * smoothstep( -0.12, 0.06, shHgt );
shA *= 1.0 - 0.45 * shDry * step( 0.55, shN( vShW.xz / 0.6 + 3.3 ) );
diffuseColor.rgb *= mix( 1.0, 0.82, shSat );
diffuseColor.a = 0.78 * shA;`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix( mix( 0.45, 0.75, shDry ), 0.3, shSat );`);
    };
    mat.customProgramCacheKey = () => 'sandwake-shore-2';
    const g = b.build();
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'dressing-shore';
    mesh.receiveShadow = true;
    mesh.position.set(cx, 0, cz);
    mesh.renderOrder = 0;
    root.add(mesh);
    state.shoreMat = mat;
    sites.push({ group: mesh, x: cx, z: cz, cull: CULL.water });
  }

  // --- Per frame ------------------------------------------------------------------------
  const lastRefresh = new THREE.Vector3(1e9, 0, 1e9);
  let lastQuality = '';
  const camXZ = new THREE.Vector3();

  function refreshVisibility(cx, cz) {
    const b = budget();
    for (const e of pools) {
      const { pool, kind, band } = e;
      if (kind === 'palm') {
        pool.minD = band === 'far' ? b.palmLod : 0;
        pool.cull = band === 'far' ? CULL.palm : b.palmLod;
      } else if (kind === 'ruin') {
        pool.minD = band === 'far' ? b.ruinLod : 0;
        pool.cull = band === 'far' ? (e.debris ? CULL.ruinDebris : CULL.ruin) : b.ruinLod;
      }
      pool.refresh(cx, cz, kind === 'reed' ? b.reeds : Infinity);
      if (kind === 'palm' && pool.mesh.material === mats.frond) pool.mesh.castShadow = b.frondShadows;
    }
    if (state.reflection) {
      state.reflection.resize(b.reflSize);
      state.water.uniforms.uReflTexel.value.set(1 / b.reflSize, 1 / b.reflSize);
      state.water.uniforms.uHQ.value = qName() === 'low' ? 0 : 1;
    }
  }

  function updateSites(cx, cz) {
    const b = budget();
    for (const s of sites) {
      const d = Math.hypot(s.x - cx, s.z - cz);
      s.group.visible = d < s.cull;
      if (s.lods) {
        const near = d < b[s.lodKey];
        s.lods[0].visible = near;
        s.lods[1].visible = !near;
      }
    }
  }

  function pushPlayer() {
    if (ctx.state.mode !== 'foot' || !colliders.list.length) return;
    const p = ctx.state.player.position;
    const v = ctx.state.player.velocity;
    const cell = colliders.grid.get(Math.floor(p.x / 32) * 100003 + Math.floor(p.z / 32));
    if (!cell) return;
    for (let k = 0; k < cell.length; k++) {
      const c = colliders.list[cell[k]];
      const dx = p.x - c.x;
      const dz = p.z - c.z;
      const rr = c.r + PLAYER_R;
      const d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr || d2 < 1e-8) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const nz = dz / d;
      p.x = c.x + nx * rr;
      p.z = c.z + nz * rr;
      const vn = v.x * nx + v.z * nz;
      if (vn < 0) {
        v.x -= vn * nx;
        v.z -= vn * nz;
      }
    }
  }

  const zenithFallback = new THREE.Color();
  function updateWater(t) {
    const W = state.water;
    if (!W) return;
    const u = W.uniforms;
    u.uTime.value = t % 1000;
    u.uWind.value.copy(world.wind.dir);
    u.uRipple.value = 0.03 + 0.1 * world.wind.strength;
    // Zenith colour: the sky's own if it is exposed, else derived from the fog colour and the
    // sun height (never a fixed day blue at night).
    const zen = ctx.world.zenithColor ?? ctx.systems.world?.sky?.zenithColor ?? ctx.systems.world?.sky?.dome?.material?.uniforms?.uZenith?.value;
    if (zen?.isColor) u.uZenith.value.copy(zen);
    else {
      const day = smoothstep(-0.1, 0.25, world.sunDir.y);
      zenithFallback.copy(world.fogColor).multiply(_zenTint).multiplyScalar(0.35 + 0.65 * day);
      u.uZenith.value.copy(zenithFallback);
    }
    const hemi = ctx.systems.world?.sky?.hemi;
    if (hemi) u.uAmbient.value.copy(hemi.color).multiplyScalar(hemi.intensity);
    // Rings around the player when wading.
    const P = ctx.state.player?.position;
    if (P) {
      const depth = W.level - (P.y ?? W.level + 1);
      const wading = ctx.state.mode === 'foot' && depth > -0.05 && depth < 1.4 ? 1 : 0;
      u.uWader.value.set(P.x, P.z, wading, 0);
    }
    const b = budget();
    const d = Math.hypot(camera.position.x - W.mesh.position.x, camera.position.z - W.mesh.position.z);
    state.reflectOn = b.reflection && d < CULL.reflection + 300;
    const L = state.reflLights;
    if (L && state.reflectOn) {
      L.rSun.position.copy(world.sunDir).multiplyScalar(1000).add(W.mesh.position);
      L.rSun.target.position.copy(W.mesh.position);
      L.rSun.target.updateMatrixWorld();
      L.rSun.color.copy(world.sunColor);
      L.rSun.intensity = 1;
      if (hemi) {
        L.rHemi.color.copy(hemi.color);
        L.rHemi.groundColor.copy(hemi.groundColor);
        L.rHemi.intensity = hemi.intensity;
      }
    }
  }

  const system = {
    /**
     * Landmark records `{type, symbol, x, z, r, yaw, seed}`; final once `whenReady` resolves
     * (also announced by the `dressing:ready {landmarks}` event).
     */
    get landmarks() {
      return state.landmarks;
    },
    /** Resolves with the landmark list as soon as the layout is computed (before meshes). */
    whenReady,
    /** The full deterministic layout (null until built). */
    get layout() {
      return state.layout;
    },
    /** True once every mesh is built. */
    get ready() {
      return state.ready;
    },
    /**
     * Colliders overlapping the disc (x, z, r): writes x, z, radius triples into `out`.
     * `minHeight` skips low pieces (vertebrae, walls, sledges...): the Waker passes 10 and
     * rides over them; the player uses 0.
     * @param {number} x @param {number} z @param {number} r @param {number[]} out
     * @param {number} [minHeight]
     * @returns {number} number of colliders written
     */
    obstaclesNear(x, z, r, out, minHeight = 0) {
      out.length = 0;
      const seen = obstaclesSeen;
      seen.clear();
      for (let gx = Math.floor((x - r) / 32); gx <= Math.floor((x + r) / 32); gx++) {
        for (let gz = Math.floor((z - r) / 32); gz <= Math.floor((z + r) / 32); gz++) {
          const cell = colliders.grid.get(gx * 100003 + gz);
          if (!cell) continue;
          for (const i of cell) {
            if (seen.has(i)) continue;
            seen.add(i);
            const c = colliders.list[i];
            if (c.h < minHeight) continue;
            if (Math.hypot(c.x - x, c.z - z) < c.r + r) out.push(c.x, c.z, c.r);
          }
        }
      }
      // Walls are low: only callers that ask for low pieces get them.
      if (minHeight < 4) structures?.solids.near(x, z, r, out);
      return out.length / 3;
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      if (jobs.length) runJobs(ctx.state.mode === 'title' ? 8 : budget().sliceMs);
      shared.uSwTime.value = t % 3600;
      shared.uSwWind.value.set(world.wind.dir.x, world.wind.dir.y, world.wind.strength);
      shared.uPxAng.value = ((camera.fov ?? 55) * Math.PI) / 180 / Math.max(1, renderer.domElement.height || 900);
      camXZ.copy(camera.position);
      const q = qName();
      if (q !== lastQuality || Math.abs(camXZ.x - lastRefresh.x) + Math.abs(camXZ.z - lastRefresh.z) > 25) {
        lastQuality = q;
        lastRefresh.copy(camXZ);
        refreshVisibility(camXZ.x, camXZ.z);
        updateSites(camXZ.x, camXZ.z);
      }
      updateFarShadows(camXZ.x, camXZ.z);
      // The bones keep a little unfogged colour in clear air (silhouettes at 5 km), but a storm
      // swallows them like everything else.
      const storm = Math.min(1, world.storm || 0);
      for (const [u, base] of fogKeepBase) u.value = base + (1 - base) * storm;
      updateWater(t);
      structures?.update();
      pushPlayer();
      if (pendingAim) applyAim();
    },
    /** Free length of a camera arm among the buildings (m). */
    clearLength(x, y, z, dx, dy, dz, len) {
      return structures ? structures.solids.clearLength(x, y, z, dx, dy, dz, len) : len;
    },
    get structures() {
      return structures;
    },
    dispose() {
      structures?.dispose();
      scene.remove(root);
      root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material?.name === 'dressing-far-shadow') o.material.dispose();
      });
      for (const m of Object.values(mats)) m.dispose();
      for (const t of Object.values(tex)) t.dispose();
      state.water?.uniforms.uDepth.value.dispose();
      state.water?.mesh.material.dispose();
      state.reflection?.dispose();
      state.shoreMat?.dispose();
    },
  };
  const obstaclesSeen = new Set();

  /** Debug-only camera aim, applied as one frame of look input (the camera owns yaw/pitch). */
  let pendingAim = null;
  function applyAim() {
    const cam = ctx.systems.camera;
    if (!pendingAim || !cam || !ctx.input?.look) return;
    const sens = 0.0022 * (ctx.settings.get('mouseSensitivity') || 1);
    const inv = ctx.settings.get('invertY') ? -1 : 1;
    let dy = pendingAim.yaw - cam.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    ctx.input.look.dx = -dy / sens;
    ctx.input.look.dy = (pendingAim.pitch - cam.pitch) / (sens * inv);
    pendingAim = null;
  }

  if (ctx.debug) {
    const framer = createFrame(ctx, () => structures?.sites ?? []);
    ctx.debug.structures = {
      /** Hold the camera on a site: see structures/debugFrame.js. */
      frame: framer.frame,
      release: framer.release,
      /** Everything built and at rest? (tools wait for it) */
      get settled() {
        return !!structures?.ready;
      },
      get sites() {
        return structures?.sites ?? [];
      },
      stats: () => structures?.stats(),
      /** Build everything now. */
      finish() {
        runJobs(Infinity);
        structures?.refresh();
      },
    };
    ctx.debug.dressing = {
      /** Build everything now (synchronously). */
      finish() {
        runJobs(Infinity);
        lastRefresh.set(1e9, 0, 1e9);
      },
      /** The layout, building everything first. */
      get layout() {
        runJobs(Infinity);
        return state.layout;
      },
      /** World point on rib `r` of skeleton `s` at curve parameter t. */
      ribPoint(s, r, t) {
        runJobs(Infinity);
        return ribPoint(state.layout.skeletons[s].ribs[r], t, { x: 0, y: 0, z: 0 });
      },
      /**
       * Triangles of the dressing drawn in the main pass now (visible and inside the camera
       * frustum; instanced meshes count every kept instance). Shadow and reflection passes
       * come on top.
       */
      triangles() {
        const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        const sph = new THREE.Sphere();
        let n = 0;
        root.traverseVisible((o) => {
          if (!o.isMesh || !o.geometry.index) return;
          if (o.frustumCulled) {
            if (o.isInstancedMesh) sph.copy(o.boundingSphere ?? o.geometry.boundingSphere).applyMatrix4(o.matrixWorld);
            else sph.copy(o.geometry.boundingSphere).applyMatrix4(o.matrixWorld);
            if (!fr.intersectsSphere(sph)) return;
          }
          n += (o.geometry.index.count / 3) * (o.isInstancedMesh ? o.count : 1);
        });
        return n;
      },
      /**
       * Put the player near a landmark and aim the camera at it.
       * @param {'skeleton'|'ruin'|'cairn'|'wreck'|'oasis'} kind
       * @param {number} index
       * @param {{dist?: number, angle?: number, abs?: boolean, pitch?: number, yawOffset?: number, at?: {x: number, z: number}}} [o]
       */
      frame(kind, index, o = {}) {
        runJobs(Infinity);
        const L = state.layout;
        const list = { skeleton: L.skeletons, ruin: L.ruins, cairn: L.cairns, wreck: L.wrecks, oasis: L.oasis ? [L.oasis] : [] }[kind];
        const target = o.at ?? list[index];
        const ang = (o.angle ?? 0) + (o.abs ? 0 : target.yaw ?? 0);
        const dist = o.dist ?? 30;
        const px = target.x + Math.cos(ang) * dist;
        const pz = target.z + Math.sin(ang) * dist;
        ctx.debug.teleport(px, pz);
        pendingAim = { yaw: Math.atan2(-(target.x - px), -(target.z - pz)) + (o.yawOffset ?? 0), pitch: o.pitch ?? 0.1 };
        lastRefresh.set(1e9, 0, 1e9);
      },
    };
  }

  return system;
}

/** Fallback zenith tint relative to the fog colour (deeper, bluer). */
const _zenTint = new THREE.Color(0.45, 0.65, 1.15);
