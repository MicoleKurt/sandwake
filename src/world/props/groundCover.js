/**
 * Small-scale ground life (docs/specs/scenery-realism.md P4): lag stones, dry grass tufts,
 * scrub bushes with a sand tail on their lee side, and the odd piece of dead wood or bone.
 * Created and updated from createAmbientSystem() (fx/ambient.js).
 *
 * Deterministic placement in 64 m cells (world hash), built a few cells per frame within a
 * 2 ms slice, instanced (one draw call per kind), distance-culled, no colliders. Ground
 * cover scales to zero over the last 15% of its range (no popping).
 * Keep-outs, read from other systems and never by editing them: First Camp (30 m), beacon
 * sites (22 m), dressing landmarks (their r), the oasis water, glass-bloom fields, and
 * anything scatter's obstaclesNear reports within 2 m (tufts and bushes).
 * Tiers: Low none; Medium / High / Ultra counts per cell as in the spec.
 * @module world/props/groundCover
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../../core/rng.js';
import { FIRST_CAMP, BEACON_SITES, WATER_LEVEL, PREVAILING_WIND, sampleTerrain } from '../heightfield.js';
import { sandAlbedoAt } from '../dressing.js';

const CELL = 64;
const TAU = Math.PI * 2;
/**
 * Drift sand against the terrain shader's own: dressing's albedo table is the pale end, the
 * drawn sand sits near two thirds of it once tone, grain and self-shadow are in.
 */
const DRIFT_K = 0.64;
const KIND = { STONE: 0, TUFT: 1, BUSH: 2, WOOD: 3, DRIFT: 4 };
const RANGE = [60, 120, 400, 200, 400];
const PER_CELL = {
  medium: [300, 40, 4, 0.25],
  high: [600, 90, 8, 0.3],
  ultra: [900, 140, 12, 0.35],
};
const CAP = [9000, 5000, 3000, 200, 3000];
/** Gravel weight per region (erg, kessamir, saltglass, ribs, ashen, narrows, tharn, emberfall). */
const GRAVEL = [0.25, 0.7, 0, 0.35, 0.6, 0.5, 0.3, 0.2];

function hash2(a, b, s) {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ s) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}
const smoothstep = (e0, e1, v) => {
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------------------
// Geometry (unit size, vertex colours)

function stoneGeo() {
  // Welded so the normals are smooth: a worn pebble, not a cut gem.
  const g = mergeVertices(new THREE.IcosahedronGeometry(1, 0).deleteAttribute('uv').deleteAttribute('normal'));
  const p = g.attributes.position;
  const r = mulberry32(77);
  const m = new Map();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!m.has(k)) m.set(k, 0.75 + 0.45 * r());
    const s = m.get(k);
    p.setXYZ(i, p.getX(i) * s, p.getY(i) * s * 0.6, p.getZ(i) * s);
  }
  g.computeVertexNormals();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) col.set([1, 1, 1], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** 7 crossed, bent blades (2 triangles each); a = 0 at the base, 1 at the tip (for sway). */
function tuftGeo() {
  const pos = [];
  const col = [];
  const sway = [];
  const r = mulberry32(31);
  const base = new THREE.Color(0x9a8a5c);
  const tip = new THREE.Color(0xd8c792);
  for (let b = 0; b < 7; b++) {
    const a = r() * TAU;
    const lean = 0.25 + 0.5 * r();
    const h = 0.6 + 0.5 * r();
    const w = 0.025 + 0.02 * r();
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = -sa * w;
    const pz = ca * w;
    const mx = ca * lean * 0.45;
    const mz = sa * lean * 0.45;
    const tx = ca * lean;
    const tz = sa * lean;
    const v = [
      [-px, 0, -pz, 0],
      [px, 0, pz, 0],
      [mx + px * 0.6, h * 0.55, mz + pz * 0.6, 0.5],
      [mx - px * 0.6, h * 0.55, mz - pz * 0.6, 0.5],
      [tx, h, tz, 1],
    ];
    const tris = [
      [0, 1, 2],
      [0, 2, 3],
      [3, 2, 4],
    ];
    for (const t of tris) {
      for (const k of t) {
        pos.push(v[k][0], v[k][1], v[k][2]);
        const c = base.clone().lerp(tip, v[k][3]).multiplyScalar(0.85 + 0.3 * r());
        col.push(c.r, c.g, c.b);
        sway.push(v[k][3]);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
  g.computeVertexNormals();
  // Blades lit as if from above (thin, double-sided).
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, n.getX(i) * 0.4, 0.9, n.getZ(i) * 0.4);
  return g;
}

/**
 * v2-join: the sand a scrub bush holds: a low tapering ridge downwind (+x), flush at its edges.
 * Its own draw, so it takes the ground's colour and slope and casts no shadow (as part of the
 * bush it was near white, level on any slope and threw a dark shape under itself).
 */
function driftGeo() {
  const NX = 12;
  const NZ = 8;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= NX; i++) {
    const u = i / NX;
    const x = -0.45 + 2.5 * u;
    // Blunt at the bush, a long point downwind.
    const w = 0.5 * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.55)), 0.8) * (1 - 0.45 * u) + 0.01;
    const top = 0.11 * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.5)), 1.2);
    for (let j = 0; j <= NZ; j++) {
      const v = (j / NZ) * 2 - 1;
      const c = Math.cos((v * Math.PI) / 2);
      pos.push(x, top * c * c - 0.035, v * w * 1.25);
      if (i < NX && j < NZ) {
        const a = i * (NZ + 1) + j;
        idx.push(a, a + 1, a + NZ + 1, a + 1, a + NZ + 2, a + NZ + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length).fill(1), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Lit mostly like the sand it lies on: under a low sun its own slope stood out as a pale board.
  const nor = g.attributes.normal;
  const v = new THREE.Vector3();
  for (let i = 0; i < nor.count; i++) {
    v.fromBufferAttribute(nor, i).multiplyScalar(0.35);
    v.y += 0.65;
    v.normalize();
    nor.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

/** Scrub bush: branching dry twigs and sprays of small grey-green leaves. */
function bushGeo() {
  const parts = [];
  const r = mulberry32(53);
  const twig = new THREE.Color(0x7a6650);
  const leaf = new THREE.Color(0x6f7355);
  const addCyl = (a, b, rad, c) => {
    const d = new THREE.Vector3().subVectors(b, a);
    const L = d.length();
    const g = new THREE.CylinderGeometry(rad * 0.6, rad, L, 3, 1, true).translate(0, L / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    g.translate(a.x, a.y, a.z);
    parts.push([g, c, 0.6]);
  };
  const grow = (p, dir, len, rad, depth) => {
    const e = p.clone().addScaledVector(dir, len);
    addCyl(p, e, rad, twig);
    if (depth >= 2) {
      // v2-join: a spray of small leaves (20 single triangles, what the old solid blob cost),
      // lit as one soft mass by normals that point out of the spray.
      const R = 0.17 + 0.1 * r();
      const lp = [];
      const ln = [];
      const n = new THREE.Vector3();
      const t1 = new THREE.Vector3();
      const t2 = new THREE.Vector3();
      for (let k = 0; k < 20; k++) {
        n.set(r() - 0.5, r() - 0.4, r() - 0.5).normalize();
        const cx = e.x + n.x * R * (0.35 + 0.75 * r());
        const cy = e.y + n.y * R * 0.75 * (0.35 + 0.75 * r());
        const cz = e.z + n.z * R * (0.35 + 0.75 * r());
        t1.set(r() - 0.5, r() - 0.2, r() - 0.5).normalize();
        t2.set(r() - 0.5, r() - 0.5, r() - 0.5).cross(t1).normalize();
        const L = 0.05 + 0.05 * r();
        const W = 0.022 + 0.014 * r();
        lp.push(cx - t2.x * W, cy - t2.y * W, cz - t2.z * W, cx + t2.x * W, cy + t2.y * W, cz + t2.z * W, cx + t1.x * L * 1.6, cy + t1.y * L * 1.6, cz + t1.z * L * 1.6);
        for (let q = 0; q < 3; q++) ln.push(n.x * 0.7, 0.45 + 0.5 * n.y, n.z * 0.7);
      }
      const spray = new THREE.BufferGeometry();
      spray.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
      spray.setAttribute('normal', new THREE.Float32BufferAttribute(ln, 3));
      parts.push([spray, leaf.clone().multiplyScalar(0.8 + 0.45 * r()), 1]);
      return;
    }
    const n = 2 + Math.floor(r() * 2);
    for (let i = 0; i < n; i++) {
      const d = dir.clone().add(new THREE.Vector3((r() - 0.5) * 1.2, 0.3 + r() * 0.4, (r() - 0.5) * 1.2)).normalize();
      grow(e, d, len * (0.6 + 0.2 * r()), rad * 0.65, depth + 1);
    }
  };
  for (let s = 0; s < 4; s++) {
    const a = (s / 4) * TAU + r();
    grow(new THREE.Vector3(Math.cos(a) * 0.05, -0.05, Math.sin(a) * 0.05), new THREE.Vector3(Math.cos(a) * 0.5, 1, Math.sin(a) * 0.5).normalize(), 0.35, 0.025, 0);
  }
  const geos = parts.map(([g, c, sw]) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
    const cnt = n.attributes.position.count;
    const col = new Float32Array(cnt * 3);
    const swa = new Float32Array(cnt);
    for (let i = 0; i < cnt; i++) {
      col.set([c.r, c.g, c.b], i * 3);
      swa[i] = sw * Math.max(0, n.attributes.position.getY(i)) * 1.5;
    }
    n.setAttribute('color', new THREE.BufferAttribute(col, 3));
    n.setAttribute('aSway', new THREE.BufferAttribute(swa, 1));
    return n;
  });
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  const swa = new Float32Array(total);
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    col.set(g.attributes.color.array, o * 3);
    swa.set(g.attributes.aSway.array, o);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('aSway', new THREE.BufferAttribute(swa, 1));
  return out;
}

/** Dead wood: a weathered branch with two stubs. */
function woodGeo() {
  const parts = [];
  const a = new THREE.CylinderGeometry(0.05, 0.07, 1.6, 5).rotateZ(Math.PI / 2 - 0.05);
  parts.push(a);
  parts.push(new THREE.CylinderGeometry(0.02, 0.035, 0.5, 4).rotateZ(0.9).translate(0.3, 0.18, 0.04));
  parts.push(new THREE.CylinderGeometry(0.018, 0.03, 0.4, 4).rotateZ(-0.7).rotateY(1.2).translate(-0.4, 0.12, -0.05));
  const geos = parts.map((g) => {
    const n = g.toNonIndexed();
    n.deleteAttribute('uv');
    const cnt = n.attributes.position.count;
    const col = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) col.set([0.62, 0.55, 0.46], i * 3);
    n.setAttribute('color', new THREE.BufferAttribute(col, 3));
    n.setAttribute('aSway', new THREE.BufferAttribute(new Float32Array(cnt), 1));
    return n;
  });
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color', 'aSway']) {
    const sz = geos[0].attributes[name].itemSize;
    const arr = new Float32Array(total * sz);
    let o = 0;
    for (const g of geos) {
      arr.set(g.attributes[name].array, o);
      o += g.attributes[name].array.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, sz));
  }
  for (const g of geos) g.dispose();
  return out;
}

const SWAY_PARS = /* glsl */ `
attribute float aSway;
uniform float uGcTime;
uniform vec3 uGcWind;
`;
const SWAY_VERT = /* glsl */ `
#ifdef USE_INSTANCING
	vec3 gcI = vec3( instanceMatrix[ 3 ][ 0 ], 0.0, instanceMatrix[ 3 ][ 2 ] );
#else
	vec3 gcI = vec3( 0.0 );
#endif
float gcPh = uGcTime * ( 1.6 + 1.4 * uGcWind.z ) + dot( gcI.xz, vec2( 0.37, 0.23 ) );
float gcA = aSway * aSway * ( 0.04 + 0.12 * uGcWind.z ) * ( 0.6 + 0.4 * sin( gcPh ) );
transformed.xz += uGcWind.xy * gcA;
`;

// ---------------------------------------------------------------------------------------
// System

/**
 * @param {any} ctx
 * @returns {{update: (dt: number, t: number) => void, dispose: () => void, stats: () => object}}
 */
export function createGroundCover(ctx) {
  const { scene, world, camera } = ctx;
  const tier = () => ctx.quality?.name ?? ctx.quality?.preset ?? 'medium';
  const root = new THREE.Group();
  root.name = 'ground-cover';
  scene.add(root);
  const uniforms = { uGcTime: { value: 0 }, uGcWind: { value: new THREE.Vector3(1, 0, 0.4) } };
  const farShadow = ctx.world?.farShadow;
  const mkMat = (sway, rough) => {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, side: sway ? THREE.DoubleSide : THREE.FrontSide });
    if (sway) {
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${SWAY_PARS}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${SWAY_VERT}`);
      };
      m.customProgramCacheKey = () => 'sandwake-ground-cover-sway-1';
    }
    return farShadow ? farShadow.install(m) : m;
  };
  const geos = [stoneGeo(), tuftGeo(), bushGeo(), woodGeo(), driftGeo()];
  const mats = [mkMat(false, 0.92), mkMat(true, 0.9), mkMat(true, 0.9), mkMat(false, 0.9), mkMat(false, 0.95)];
  const meshes = geos.map((g, k) => {
    const m = new THREE.InstancedMesh(g, mats[k], CAP[k]);
    m.count = 0;
    m.frustumCulled = false;
    m.receiveShadow = true;
    m.castShadow = k !== KIND.STONE && k !== KIND.DRIFT;
    m.name = ['ground-stones', 'ground-tufts', 'ground-bushes', 'ground-wood', 'ground-drifts'][k];
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP[k] * 3).fill(1), 3);
    root.add(m);
    return m;
  });

  /** cell key -> Float32Array records [kind, x, y, z, yaw, scale, r, g, b, slope x, slope z] */
  const cells = new Map();
  const queue = [];
  const STRIDE = 11;
  let lastCx = NaN;
  let lastCz = NaN;
  const lastFill = new THREE.Vector3(Infinity, 0, 0);
  let dirty = false;
  const obst = [];
  const sandC = { r: 0, g: 0, b: 0 };

  function keptOut(x, z, r) {
    if (Math.hypot(x - FIRST_CAMP.x, z - FIRST_CAMP.z) < 30) return true;
    for (const b of BEACON_SITES) if (Math.hypot(x - b.x, z - b.z) < 22) return true;
    const lm = ctx.systems?.dressing?.landmarks;
    if (lm) for (const l of lm) if (Math.hypot(x - l.x, z - l.z) < (l.r ?? 0) + r) return true;
    const gb = ctx.systems?.glassbloom?.fields;
    if (gb) for (const f of gb) if (Math.hypot(x - f.x, z - f.z) < (f.r ?? 30) + r) return true;
    return false;
  }

  /** Build one cell's records (deterministic). */
  function buildCell(ci, cj) {
    const per = PER_CELL[tier()] ?? PER_CELL.medium;
    const x0 = ci * CELL;
    const z0 = cj * CELL;
    // 9 x 9 grid: height, surface class and region data.
    const G = 9;
    const H = new Float32Array(G * G);
    const sand = new Uint8Array(G * G);
    const grav = new Float32Array(G * G);
    const D = new Float32Array(G * G);
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const x = x0 + (i / (G - 1)) * CELL;
        const z = z0 + (j / (G - 1)) * CELL;
        const s = sampleTerrain(x, z);
        H[j * G + i] = s.h;
        const rockish = s.rock - s.sandTop > -0.3;
        sand[j * G + i] = rockish ? 2 : s.salt > 0.4 || s.tharn > 0.6 ? 0 : 1;
        grav[j * G + i] = (GRAVEL[s.region] ?? 0.3) + (rockish ? 0.3 : 0);
        D[j * G + i] = s.dune;
      }
    }
    let mean = 0;
    for (let k = 0; k < H.length; k++) mean += H[k] / H.length;
    let hi = -Infinity;
    for (let k = 0; k < H.length; k++) hi = Math.max(hi, H[k]);
    const at = (tab, u, v) => {
      const fx = Math.min(G - 1.001, Math.max(0, u * (G - 1)));
      const fz = Math.min(G - 1.001, Math.max(0, v * (G - 1)));
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      const a = fx - i;
      const b = fz - j;
      return (tab[j * G + i] * (1 - a) + tab[j * G + i + 1] * a) * (1 - b) + (tab[(j + 1) * G + i] * (1 - a) + tab[(j + 1) * G + i + 1] * a) * b;
    };
    const near = (u, v) => sand[Math.round(v * (G - 1)) * G + Math.round(u * (G - 1))];
    const recs = [];
    const rand = mulberry32((hash2(ci, cj, 0x5eed) * 4294967296) >>> 0);
    const push = (kind, x, y, z, yaw, s, c, sx = 0, sz = 0) => recs.push(kind, x, y, z, yaw, s, c[0], c[1], c[2], sx, sz);
    const slopeAt = (u, v) => {
      const e = 1 / (G - 1);
      const hx = at(H, Math.min(1, u + e), v) - at(H, Math.max(0, u - e), v);
      const hz = at(H, u, Math.min(1, v + e)) - at(H, u, Math.max(0, v - e));
      return Math.hypot(hx, hz) / (2 * e * CELL);
    };
    // Floors: little dune relief here (interdune corridors, pans, dune feet).
    const floorK = (u, v) => smoothstep(3.0, 0.6, at(D, u, v)) * (0.6 + 0.4 * smoothstep(1.5, -1.5, at(H, u, v) - mean));
    void hi;
    const nStone = Math.round(per[0]);
    for (let k = 0; k < nStone; k++) {
      const u = rand();
      const v = rand();
      const cls = near(u, v);
      if (cls === 0) continue;
      const g = at(grav, u, v);
      const f = floorK(u, v);
      // Gravel sheets stretched along the wind, broken.
      const sheet = 0.5 + 0.5 * Math.sin((u * CELL + x0) * 0.05 * PREVAILING_WIND.z - (v * CELL + z0) * 0.05 * PREVAILING_WIND.x + Math.sin((u + v) * 9));
      if (rand() > g * (0.35 + 0.65 * f) * (0.4 + 0.6 * sheet) * 1.6) continue;
      const x = x0 + u * CELL;
      const z = z0 + v * CELL;
      if (slopeAt(u, v) > 0.45) continue;
      const s = 0.03 + 0.12 * Math.pow(rand(), 2.2);
      const y = at(H, u, v) - s * 0.25;
      const tone = 0.55 + 0.35 * rand();
      const varn = rand() < 0.15;
      push(KIND.STONE, x, y, z, rand() * TAU, s, varn ? [0.3, 0.19, 0.14] : [0.36 * tone + 0.06, 0.28 * tone + 0.05, 0.21 * tone + 0.04]);
    }
    const nTuft = Math.round(per[1]);
    for (let k = 0; k < nTuft; k++) {
      const u = rand();
      const v = rand();
      if (near(u, v) !== 1) continue;
      const f = floorK(u, v);
      if (rand() > 0.2 + 0.8 * f) continue;
      if (slopeAt(u, v) > 0.3) continue;
      const x = x0 + u * CELL;
      const z = z0 + v * CELL;
      const y = at(H, u, v);
      if (y < WATER_LEVEL + 0.5 || keptOut(x, z, 1)) continue;
      // Tufts grow in small groups.
      const nG = 1 + Math.floor(rand() * 3);
      for (let q = 0; q < nG; q++) {
        const gx = x + (rand() - 0.5) * 1.6;
        const gz = z + (rand() - 0.5) * 1.6;
        const s = 0.25 + 0.3 * rand();
        const tone = 0.8 + 0.3 * rand();
        push(KIND.TUFT, gx, y - 0.03, gz, rand() * TAU, s, [tone, tone * (0.97 + 0.06 * rand()), tone * 0.95]);
      }
    }
    const nBush = per[2] * (0.5 + rand());
    for (let k = 0; k < nBush; k++) {
      const u = rand();
      const v = rand();
      if (near(u, v) !== 1) continue;
      const f = floorK(u, v);
      if (rand() > 0.15 + 0.85 * f || slopeAt(u, v) > 0.25) continue;
      const x = x0 + u * CELL;
      const z = z0 + v * CELL;
      const y = at(H, u, v);
      if (y < WATER_LEVEL + 0.5 || keptOut(x, z, 3)) continue;
      ctx.systems?.scatter?.obstaclesNear?.(x, z, 2, obst);
      if (obst.length) continue;
      // Tail along the prevailing wind (the geometry's +x).
      const tone = 0.85 + 0.3 * rand();
      const size = 0.4 + 0.8 * rand();
      const yaw = Math.atan2(-PREVAILING_WIND.z, PREVAILING_WIND.x);
      // v2-join: on the ground itself (the 8 m grid stood up to 0.3 m off it), the drift in the
      // ground's own colour and lying on its slope.
      const E = 0.8 * size;
      const cx = x + PREVAILING_WIND.x * E;
      const cz = z + PREVAILING_WIND.z * E;
      const sx = (sampleTerrain(cx + E, cz).h - sampleTerrain(cx - E, cz).h) / (2 * E);
      const sz = (sampleTerrain(cx, cz + E).h - sampleTerrain(cx, cz - E).h) / (2 * E);
      const y1 = sampleTerrain(x, z).h;
      sandAlbedoAt(sampleTerrain, x, z, sandC);
      push(KIND.BUSH, x, y1 - 0.02, z, yaw, size, [tone, tone, tone]);
      push(KIND.DRIFT, x, y1, z, yaw, size, [sandC.r * DRIFT_K, sandC.g * DRIFT_K, sandC.b * DRIFT_K], sx, sz);
    }
    if (rand() < per[3]) {
      const u = 0.2 + 0.6 * rand();
      const v = 0.2 + 0.6 * rand();
      const x = x0 + u * CELL;
      const z = z0 + v * CELL;
      if (near(u, v) === 1 && floorK(u, v) > 0.3 && !keptOut(x, z, 3)) push(KIND.WOOD, x, at(H, u, v) - 0.04, z, rand() * TAU, 0.6 + 0.6 * rand(), [1, 1, 1]);
    }
    return new Float32Array(recs);
  }

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const qn = new THREE.Quaternion();
  const nrm = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const e = new THREE.Euler();
  const vp = new THREE.Vector3();
  const vs = new THREE.Vector3();
  const col = new THREE.Color();
  function fill() {
    for (const m of meshes) m.count = 0;
    const cx = camera.position.x;
    const cz = camera.position.z;
    for (const recs of cells.values()) {
      if (!recs) continue;
      for (let o = 0; o < recs.length; o += STRIDE) {
        const kind = recs[o];
        const x = recs[o + 1];
        const z = recs[o + 3];
        const d = Math.hypot(x - cx, z - cz);
        const R = RANGE[kind];
        if (d > R) continue;
        const m = meshes[kind];
        if (m.count >= CAP[kind]) continue;
        // Scale to zero over the last 15% of the range.
        const fade = 1 - smoothstep(R * 0.85, R, d);
        const s = recs[o + 5] * fade;
        e.set(kind === KIND.STONE ? (hash2(o, kind, 3) - 0.5) * 0.6 : 0, recs[o + 4], kind === KIND.STONE ? (hash2(o, kind, 5) - 0.5) * 0.6 : 0);
        q.setFromEuler(e);
        if (recs[o + 9] !== 0 || recs[o + 10] !== 0) {
          // Lie on the slope: turn up onto the ground's normal.
          nrm.set(-recs[o + 9], 1, -recs[o + 10]).normalize();
          q.premultiply(qn.setFromUnitVectors(UP, nrm));
        }
        vp.set(x, recs[o + 2], z);
        if (kind === KIND.STONE) vs.set(s * (0.8 + 0.5 * hash2(o, 1, 7)), s, s * (0.8 + 0.5 * hash2(o, 2, 7)));
        else vs.set(s, s, s);
        m4.compose(vp, q, vs);
        m.setMatrixAt(m.count, m4);
        col.setRGB(recs[o + 6], recs[o + 7], recs[o + 8]);
        m.setColorAt(m.count, col);
        m.count++;
      }
    }
    for (const m of meshes) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.visible = m.count > 0;
    }
    lastFill.copy(camera.position);
    dirty = false;
  }

  function wantCells() {
    const ci = Math.floor(camera.position.x / CELL);
    const cj = Math.floor(camera.position.z / CELL);
    if (ci === lastCx && cj === lastCz) return;
    lastCx = ci;
    lastCz = cj;
    const R = Math.ceil(RANGE[KIND.BUSH] / CELL);
    for (let dj = -R; dj <= R; dj++) {
      for (let di = -R; di <= R; di++) {
        const k = `${ci + di},${cj + dj}`;
        if (cells.has(k)) continue;
        cells.set(k, null);
        queue.push([ci + di, cj + dj, Math.hypot(di, dj)]);
      }
    }
    queue.sort((a, b) => a[2] - b[2]);
    for (const k of cells.keys()) {
      const [a, b] = k.split(',').map(Number);
      if (Math.abs(a - ci) > R + 1 || Math.abs(b - cj) > R + 1) cells.delete(k);
    }
  }

  const offQ = ctx.events?.on?.('quality:change', () => {
    cells.clear();
    queue.length = 0;
    lastCx = NaN;
    dirty = true;
  });

  return {
    update(dt, t) {
      const on = tier() !== 'low' && ctx.state?.mode !== 'title';
      root.visible = on;
      if (!on) return;
      uniforms.uGcTime.value = t % 1000;
      const w = world.wind;
      if (w) uniforms.uGcWind.value.set(w.dir.x, w.dir.y, w.strength);
      wantCells();
      const t0 = performance.now();
      while (queue.length && performance.now() - t0 < 2) {
        const [a, b] = queue.shift();
        const k = `${a},${b}`;
        if (!cells.has(k)) continue;
        cells.set(k, buildCell(a, b));
        dirty = true;
      }
      if (dirty || camera.position.distanceToSquared(lastFill) > 36) fill();
    },
    stats() {
      return { cells: cells.size, queue: queue.length, counts: meshes.map((m) => m.count) };
    },
    dispose() {
      offQ?.();
      scene.remove(root);
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
