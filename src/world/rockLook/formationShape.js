/**
 * Formation shape, realism pass (docs/specs/scenery-realism.md P1a, P1b).
 *
 * `scatter.js` keeps its planning, colliders, talus apron and meshing; it delegates three
 * things here with one-line edits:
 *  - `FORM_LOD`: the surface-nets budget, per quality tier (`setFormationTier`).
 *  - `formationFieldLook()`: the rock field of a formation. Compared with the old field:
 *      P1a  hardness is box-filtered to the mesh cell (`hardnessLod`, prefix sums, O(1)), so
 *           no bed thinner than about two cells reaches the mesh: no paper flanges, flakes or
 *           holes; fine relief is faded with the cell size.
 *      P1b  a stepped profile from the strata section (cliff units near vertical, the
 *           thickest slope units lie back as benches), a caprock that overhangs the unit
 *           below with bays cut into its lip, buttresses and recesses 25-35 m apart in cliff
 *           units, alcoves under hard units, and raised remnant blocks on the top.
 *     Every feature is carved inward from today's envelope (never outward), and nothing
 *     changes below the talus top + 3 m, so colliders, the apron and keep-outs hold.
 *  - `cleanFormationNet()`: after meshing, quads whose winding disagrees with the field
 *     normal are flipped and connected pieces under 40 triangles are dropped.
 *
 * Pure, allocation-light, no THREE: usable in tests and workers.
 * @module world/rockLook/formationShape
 */
import { getStrataLUTs, strataY, STRATA_SIZE, STRATA_PERIOD } from '../rockMaterial.js';
import { createNoise } from '../../core/noise.js';
import { heightAt } from '../heightfield.js';
import { mulberry32 } from '../../core/rng.js';

const TAU = Math.PI * 2;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function smoothstep(e0, e1, v) {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------------------
// Budgets per tier (surface quads at LOD 0, smallest cell). LOD 1 and 2 keep factors 2, 4.

// The spec's starting budgets (16k / 28k / 40k quads) cost 2-5 s of build per formation
// and 100k+ triangles each at LOD 0; these keep build time and triangles near today's.
// Coarse LODs keep Low's cell size (factors scaled by the finer LOD 0 cell).
const TIERS = {
  low: { quads0: 10000, minCell: 1.3, factor: [1, 2, 4] },
  medium: { quads0: 11000, minCell: 1.25, factor: [1, 2.1, 4.2] },
  high: { quads0: 13000, minCell: 1.2, factor: [1, 2.3, 4.6] },
  ultra: { quads0: 16000, minCell: 1.1, factor: [1, 2.5, 5] },
};

/** Live formation meshing budget (mutated by `setFormationTier`; Low = the old values). */
export const FORM_LOD = { quads0: 10000, minCell: 1.3, maxCell: 5.5, factor: [1, 2, 4] };

/**
 * Select the meshing budget of a quality tier (applies to geometry built afterwards).
 * @param {string} name 'low' | 'medium' | 'high' | 'ultra'
 */
export function setFormationTier(name) {
  const t = TIERS[name] ?? TIERS.low;
  FORM_LOD.quads0 = t.quads0;
  FORM_LOD.minCell = t.minCell;
  FORM_LOD.factor = t.factor.slice();
}

// ---------------------------------------------------------------------------------------
// Box-filtered hardness (P1a)

/** Per palette: prefix sums over the doubled (mirrored) section of macro and fine hardness. */
let PREFIX = null;
const N2X = 2 * STRATA_SIZE;
const TEX_PER_M = STRATA_SIZE / STRATA_PERIOD;

function prefixSums() {
  if (PREFIX) return PREFIX;
  PREFIX = getStrataLUTs().map((lut) => {
    const macro = new Float64Array(N2X + 1);
    const fine = new Float64Array(N2X + 1);
    for (let k = 0; k < N2X; k++) {
      const i = k < STRATA_SIZE ? k : N2X - 1 - k;
      macro[k + 1] = macro[k] + lut.macro[i];
      fine[k + 1] = fine[k] + lut.fine[i];
    }
    return { macro, fine };
  });
  return PREFIX;
}

/** Sum of a circular prefix table over integer texels [a, b] (any integers, b >= a). */
function circSum(P, a, b) {
  const total = P[N2X];
  const n = b - a + 1;
  const wraps = Math.floor(n / N2X);
  let s = wraps * total;
  const rem = n - wraps * N2X;
  if (rem <= 0) return s;
  let lo = a % N2X;
  if (lo < 0) lo += N2X;
  const hi = lo + rem;
  if (hi <= N2X) s += P[hi] - P[lo];
  else s += P[N2X] - P[lo] + P[hi - N2X];
  return s;
}

const HL = { macro: 0.5, fine: 0.5 };

/**
 * Hardness of a palette's section around strata coordinate `sy`, box-filtered over
 * +-`halfM` metres of section (the mesh never sees a bed thinner than the window).
 * @param {number} palette
 * @param {number} sy strata coordinate (`strataY`)
 * @param {number} halfM half window, metres
 * @returns {{macro: number, fine: number}} shared scratch object
 */
export function hardnessLod(palette, sy, halfM) {
  const tabs = prefixSums();
  const P = tabs[palette] ?? tabs[0];
  const t = (sy / STRATA_PERIOD) * STRATA_SIZE;
  const w = Math.max(0.5, halfM * TEX_PER_M);
  const a = Math.floor(t - w);
  const b = Math.max(a, Math.floor(t + w));
  const n = b - a + 1;
  HL.macro = circSum(P.macro, a, b) / n;
  HL.fine = circSum(P.fine, a, b) / n;
  return HL;
}

// ---------------------------------------------------------------------------------------
// Per-formation look data (P1b), built once per shape and cached on it.

/**
 * @typedef {Object} FormationLook
 * @property {number} y0        table origin (world y)
 * @property {Float32Array} inset  bench inset (m) per 0.5 m of height above y0
 * @property {number} capBot    caprock base (world y, centre column)
 * @property {number} overhang  extra recess under the cap lip, metres
 * @property {number} overD     depth of the undercut zone below the cap, metres
 * @property {number} nButt     buttresses around the perimeter
 * @property {Float32Array} buttA recess depth between buttresses, per buttress cell
 * @property {number} buttPh    buttress phase
 * @property {number[][]} alcoves [phi, floorY, height, halfWidth, depth]
 * @property {number[][]} remnants [x, z, radius, height, yaw, squareness]
 * @property {number} topExtra  tallest remnant, metres
 * @property {number} bayK      bay noise circle radius
 * @property {number} bayD      bay depth, metres
 * @property {number} f0        strataY offset at the formation centre
 * @property {number} dropD     height of the step in the top line, metres (0 = none)
 * @property {number} dropS     noise scale of the lowered part of the top, metres
 * @property {number} dropBias  noise bias (how much of the top is lowered)
 * @property {number} warpK     noise circle radius for the 25-35 m outline warp of wrap tiers
 */

const STEP = 0.5;

/**
 * Look data of a formation (cached on `shape.look`).
 * @param {any} shape FormationShape from scatter.js
 * @param {{angLerp: Function, enclosureR: Function, profileScale: Function}} dep
 * @returns {FormationLook}
 */
export function formationLook(shape, dep) {
  if (shape.look) return shape.look;
  const { spec } = shape;
  const rand = mulberry32((spec.seed ^ 0x6c3a91f5) >>> 0);
  const H = shape.height;
  const kind = spec.kind;
  const stepped = kind === 'butte' || kind === 'tower';
  const f0 = strataY(spec.x, 0, spec.z);
  const y0 = shape.baseY - 10;
  const nT = Math.ceil((H + 40) / STEP) + 2;
  const inset = new Float32Array(nT);
  let meanR = 0;
  for (let k = 0; k < shape.plan.length; k++) meanR += shape.plan[k] / shape.plan.length;
  let talusTop = 0;
  for (let k = 0; k < shape.talus.length; k++) talusTop = Math.max(talusTop, shape.gBase[k] + shape.talus[k]);
  const yStart = talusTop + 3;
  // Caprock: the top 6-14 m stay hard and overhang the unit below.
  const capT = kind === 'fin' ? 4 + 4 * rand() : 6 + 8 * rand();
  const capBot = shape.topY - capT;
  const overhang = kind === 'spire' ? 0.8 + 1.2 * rand() : 1.5 + 2 * rand();
  const overD = 5 + 4 * rand();
  // Benches: the thickest slope-forming units between the talus top and the undercut lie
  // back at about 37 degrees; cliff units lean in by a few degrees.
  if (stepped) {
    const lut = getStrataLUTs()[spec.palette] ?? getStrataLUTs()[0];
    const soft = new Uint8Array(nT);
    for (let j = 0; j < nT; j++) {
      const y = y0 + j * STEP;
      const h = hardnessLod(spec.palette, y + f0, 1.5);
      soft[j] = h.macro < 0.5 ? 1 : 0;
    }
    void lut;
    const runs = [];
    let j = 0;
    while (j < nT) {
      if (!soft[j]) {
        j++;
        continue;
      }
      let e = j;
      while (e < nT && soft[e]) e++;
      const ya = y0 + j * STEP;
      const yb = y0 + e * STEP;
      if (ya > yStart + 4 && yb < capBot - overD - 3 && yb - ya >= 4) runs.push([j, e, yb - ya]);
      j = e;
    }
    runs.sort((a, b) => b[2] - a[2]);
    const maxBench = kind === 'tower' ? 2 : 3;
    const budget = Math.min(0.3 * meanR, kind === 'tower' ? 14 : 38);
    const pick = [];
    let used = 0;
    for (const r of runs) {
      if (pick.length >= maxBench) break;
      const th = Math.min(r[2], 12);
      const add = Math.min(th * 1.33, budget - used);
      if (add < 3) continue;
      pick.push([r[0], r[1], add]);
      used += add;
    }
    const rate = new Float32Array(nT);
    for (let q = 0; q < nT; q++) rate[q] = 0.05 * STEP;
    for (const [a, b, add] of pick) for (let q = a; q < b; q++) rate[q] = add / (b - a);
    let acc = 0;
    for (let q = 0; q < nT; q++) {
      inset[q] = acc;
      acc += rate[q];
    }
  }
  // Buttresses and recesses 25-35 m apart in cliff units.
  const perim = TAU * meanR * Math.sqrt(spec.stretch);
  const spacing = 25 + 10 * rand();
  const nButt = kind === 'spire' ? Math.max(5, Math.round(perim / 18)) : Math.min(48, Math.max(6, Math.round(perim / spacing)));
  const buttA = new Float32Array(nButt);
  for (let k = 0; k < nButt; k++) buttA[k] = (kind === 'spire' ? 1.2 + 1.5 * rand() : 3 + 4 * rand()) * (rand() < 0.2 ? 0.3 : 1);
  const buttPh = rand();
  // Alcoves: under a hard unit, in the soft unit below it.
  const alcoves = [];
  if (kind !== 'spire' && kind !== 'fin') {
    const want = 2 + Math.floor(rand() * 5);
    const tops = [];
    let prevSoft = null;
    for (let y = yStart + 10; y < capBot + 1; y += STEP) {
      const s = hardnessLod(spec.palette, y + f0, 1.0).macro < 0.5;
      if (prevSoft === true && !s) tops.push(y);
      prevSoft = s;
    }
    tops.push(capBot);
    for (let tries = 0; tries < 40 && alcoves.length < want; tries++) {
      const yTop = tops[Math.floor(rand() * tops.length)];
      const h = 6 + 9 * rand();
      const hw = (10 + 20 * rand()) * 0.5;
      const depth = 3 + 5 * rand();
      const phi = rand() * TAU;
      const floorY = yTop - h;
      if (floorY < yStart + 2) continue;
      // Wraps: only where the wall stands at least the alcove depth outside the enclosure.
      const R = dep.angLerp(shape.plan, phi) * dep.profileScale(kind, clamp01((floorY + h * 0.5 - shape.baseY) / H));
      if (shape.encl && R - dep.enclosureR(shape, phi, floorY) < depth + 1) continue;
      if (alcoves.some((a) => Math.abs(((a[0] - phi + Math.PI * 3) % TAU) - Math.PI) * R < a[3] + hw + 6 && Math.abs(a[1] - floorY) < 15)) continue;
      alcoves.push([phi, floorY, h, hw, depth]);
    }
  }
  // Remnant blocks on the top (broken top line).
  const remnants = [];
  let topExtra = 0;
  if (kind === 'butte' || kind === 'tower') {
    const n = 1 + Math.floor(rand() * 3);
    const rTop = meanR * dep.profileScale(kind, 1) - (stepped ? inset[nT - 1] : 0);
    for (let i = 0; i < n; i++) {
      const a = rand() * TAU;
      const d = rTop * 0.45 * Math.sqrt(rand());
      const rad = Math.max(8, rTop * (0.16 + 0.16 * rand()));
      const h = 5 + 7 * rand();
      remnants.push([spec.x + Math.cos(a) * d, spec.z + Math.sin(a) * d, rad, h, rand() * Math.PI, 3 + 3 * rand()]);
      topExtra = Math.max(topExtra, h + 2);
    }
  }
  shape.look = {
    y0,
    inset,
    capBot,
    overhang,
    overD,
    nButt,
    buttA,
    buttPh,
    alcoves,
    remnants,
    topExtra,
    bayK: Math.max(2, meanR / 14),
    bayD: 2 + 3 * rand(),
    f0,
    yStart,
    dropD: 0,
    dropS: 60,
    dropBias: 0,
    warpK: Math.max(1.5, (TAU * meanR * Math.sqrt(spec.stretch)) / (TAU * 30)),
  };
  // Broken top line (independent of the mesh cell, so it reads at any distance): on buttes
  // and towers part of the top has lost its caprock and stands 8-22 m lower.
  if (stepped) {
    const Lk = shape.look;
    Lk.dropD = Math.min(0.2 * H, (kind === 'tower' ? 6 : 8) + 14 * rand());
    Lk.dropS = Math.max(35, meanR * (0.55 + 0.4 * rand()));
    Lk.dropBias = -0.25 + 0.3 * rand();
  }
  return shape.look;
}

/**
 * Extra height above `topY` that the look adds (remnant blocks), for the meshing grid.
 * @param {any} shape
 * @param {object} dep same as formationLook
 */
export function formationTopExtra(shape, dep) {
  return formationLook(shape, dep).topExtra;
}

function insetAt(L, y) {
  const t = (y - L.y0) / STEP;
  if (t <= 0) return 0;
  const n = L.inset.length - 1;
  if (t >= n) return L.inset[n];
  const i = Math.floor(t);
  const f = t - i;
  return L.inset[i] * (1 - f) + L.inset[i + 1] * f;
}

/** 3D value noise in [-1, 1] (same lattice idea as scatter.js, own hash). */
function vh(seed, i, j, k) {
  let h = (seed ^ Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca77) ^ Math.imul(k, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}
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
  const x00 = vh(seed, xi, yi, zi) * (1 - ux) + vh(seed, xi + 1, yi, zi) * ux;
  const x10 = vh(seed, xi, yi + 1, zi) * (1 - ux) + vh(seed, xi + 1, yi + 1, zi) * ux;
  const x01 = vh(seed, xi, yi, zi + 1) * (1 - ux) + vh(seed, xi + 1, yi, zi + 1) * ux;
  const x11 = vh(seed, xi, yi + 1, zi + 1) * (1 - ux) + vh(seed, xi + 1, yi + 1, zi + 1) * ux;
  const a = x00 * (1 - uy) + x10 * uy;
  const b = x01 * (1 - uy) + x11 * uy;
  return a * (1 - uz) + b * uz;
}

/** Most the dressing of a wrap's lower tiers can stand outside the enclosure outline, metres. */
const DRESS_MAX = 13;
/** Radius of the rounded shoulder at a tier's top edge, metres (plus up to 1.5 m of noise). */
const SHOULDER = 1.05;
/** Column record layout (per (x, z) of the meshing grid). */
const C_RR = 0;
const C_PHI = 1;
const C_TOP = 2;
const C_PLAN = 3;
const C_YB = 4;
const C_FOFF = 5;
const C_BAY = 6;
const C_BUTT = 7;
const C_FLUTE = 8;
const C_TERR = 9;
const C_FOOT = 10;
const C_J = 11; // two joints x (d, h, h2)
const C_ALC = 17;
const C_WARP = 18;
const C_RHO = 19;
const C_PHT = 20; // phi as a table coordinate, 0..NPHI
const C_DIP = 21;
const C_B0 = 22; // v2-props M1: block column coordinate across joint set 0 (spacings)
const C_B1 = 23; //   ... and across joint set 1
const C_APR = 24; // v2-props review 2: talus apron surface under the column (NaN: not read yet)
const C_RWALL = 25; //   ... and the wall radius at the talus top at this angle
const C_STRIDE = 26;
const NPHI = 256;
const YSTEP = 2;

/**
 * Rock field of a formation (metres, positive inside). Replaces scatter.js's field.
 *
 * Cost: everything that depends only on the column (x, z) - radius, angle, top line, plan
 * outline, strata offset, joint distances, buttress and flute phase, terrain height - is
 * computed once per column of the meshing grid (`field.setGrid(grid)`), everything that
 * depends only on height comes from per-row tables, and the noises that vary over (angle,
 * height) are 256 x H/2 tables; the inner sample is lookups plus a 3D value noise in the
 * thin band around the surface.
 * @param {any} shape FormationShape
 * @param {number} noiseBand scatter.js passes 1.3 + 2 * cell
 * @param {{angLerp: Function, enclosureR: Function, profileScale: Function, jointCarve: Function, hash32?: Function, levels?: number[]}} dep
 * @returns {((x: number, y: number, z: number, rMaxY: number) => number) & {setGrid: Function, terrainAt: Function}}
 */
export function formationFieldLook(shape, noiseBand, dep) {
  const { spec } = shape;
  const H = shape.height;
  const L = formationLook(shape, dep);
  const cell = Math.max(0.5, (noiseBand - 1.3) / 2);
  const kind = spec.kind;
  const nzN = createNoise(spec.seed ^ 0x5151);
  const nzB = createNoise(spec.seed ^ 0x2e77);
  const fluteN = Math.max(8, Math.round((TAU * spec.r * Math.sqrt(spec.stretch)) / (kind === 'spire' ? 6 : 10)));
  // Fluting and single beds survive only where the mesh can hold them; the stepped profile,
  // the caprock, the top line, buttresses and alcoves do not depend on the cell.
  const fluteA = (kind === 'spire' || kind === 'tower' ? 1.2 : 0.9) * smoothstep(3.2, 1.6, cell);
  const seedN = spec.seed & 0xffff;
  const fineK = smoothstep(2.6, 1.2, cell);
  const fineBed = cell <= 1.0 ? 0.6 : 0;
  const half = Math.max(1.0, Math.min(cell, 3));
  const pal = spec.palette;
  const coarse = smoothstep(2.2, 4, cell);
  const bot = shape.baseY - 6;
  const nB = L.nButt;
  const buttTab = L.buttA;
  const encl = shape.encl;
  const clr = 1.5 + 0.6 * Math.min(cell, 4);
  const erosion = shape.erosion;
  const joints = shape.joints;
  const nAlc = L.alcoves.length;
  // Alcoves the mesh cannot hold (under 1.5 cells wide or high) are left to the occlusion.
  const alcOn = L.alcoves.map((a) => a[3] >= 1.5 * cell && a[2] >= 1.5 * cell);
  const hasAlc = alcOn.some(Boolean);

  // ---- tables over height (strata coordinate), 0.25 m.
  const sy0 = shape.baseY - 30;
  const nS = Math.ceil((H + L.topExtra + 80) / 0.25) + 2;
  const hardT = new Float32Array(nS);
  const fineT = new Float32Array(nS);
  for (let i = 0; i < nS; i++) {
    const h = hardnessLod(pal, sy0 + i * 0.25 + L.f0, half);
    hardT[i] = h.macro;
    fineT[i] = h.fine;
  }
  // v2-props M1 6.1: cliff units (runs of hard rock) numbered, so each block column retreats
  // by its own amount in each unit. Filtered at 1.5 m whatever the cell, so every LOD has
  // the same units (the same skyline and wall plan at 2 km as at 50 m).
  const unitT = new Int16Array(nS);
  const unitLo = [0];
  {
    let u = 0;
    let prev = -1;
    for (let i = 0; i < nS; i++) {
      const hard = hardnessLod(pal, sy0 + i * 0.25 + L.f0, 1.5).macro > 0.5 ? 1 : 0;
      if (hard !== prev) {
        u++;
        unitLo[u] = i;
      }
      prev = hard;
      unitT[i] = u;
    }
    unitLo[u + 1] = nS;
  }
  // Block columns between two vertical joint sets: set 0 is the formation's first joint
  // family (its slots lie on block boundaries); set 1 crosses it at 80-100 degrees (the
  // shape's second family is within 30 degrees of the first, too close to make blocks).
  const J0 = shape.joints[0];
  const a1 = Math.atan2(J0.dz, J0.dx) + ((80 + 20 * ((spec.seed >>> 7) % 1000) / 1000) * Math.PI) / 180;
  const J1 = { dx: Math.cos(a1), dz: Math.sin(a1), s: shape.joints[1].s * 1.1, o: shape.joints[1].o };
  const blocksOn = kind !== 'fin';
  const blockMax = kind === 'spire' ? 1.6 : kind === 'fin' ? 2.2 : 7.5;
  const capStep = kind === 'butte' || kind === 'tower' ? 2.4 : kind === 'spire' ? 0.8 : 1.4;
  const seedBk = (spec.seed ^ 0x3b1d) >>> 0;
  // The steps between blocks and between units are ramps one cell wide (a jump in the field
  // gives surface nets torn faces and wrong normals); corners stay as sharp as the mesh allows.
  const rampW = 0.9 * cell + 0.3;
  const insOf = (b0, b1, unit) => {
    const h = hash(seedBk, b0 * 7919 + b1, unit, 83) / 4294967296;
    return 0.6 + blockMax * h * h;
  };
  /** Block inset at column o and strata row si, ramped across unit boundaries too. */
  const blockInsY = (o, si) => {
    const un = unitT[si];
    const lo = (si - unitLo[un]) * 0.25;
    const hi = (unitLo[un + 1] - si) * 0.25;
    let ins = blockIns(col[o + C_B0], col[o + C_B1], un);
    if (lo < rampW && un > 1) ins += (blockIns(col[o + C_B0], col[o + C_B1], un - 1) - ins) * 0.5 * (1 - lo / rampW);
    else if (hi < rampW) ins += (blockIns(col[o + C_B0], col[o + C_B1], un + 1) - ins) * 0.5 * (1 - hi / rampW);
    return ins;
  };
  const blockIns = (u0, u1, unit) => {
    const b0 = Math.floor(u0);
    const b1 = Math.floor(u1);
    const f0 = u0 - b0;
    const f1 = u1 - b1;
    const e0 = Math.min(0.5, rampW / J0.s);
    const e1 = Math.min(0.5, rampW / J1.s);
    let n0 = b0;
    let t0 = 0;
    if (f0 < e0) {
      n0 = b0 - 1;
      t0 = 0.5 * (1 - f0 / e0);
    } else if (f0 > 1 - e0) {
      n0 = b0 + 1;
      t0 = 0.5 * (1 - (1 - f0) / e0);
    }
    let n1 = b1;
    let t1 = 0;
    if (f1 < e1) {
      n1 = b1 - 1;
      t1 = 0.5 * (1 - f1 / e1);
    } else if (f1 > 1 - e1) {
      n1 = b1 + 1;
      t1 = 0.5 * (1 - (1 - f1) / e1);
    }
    let v = (1 - t0) * (1 - t1) * insOf(b0, b1, unit);
    if (t0 > 0) v += t0 * (1 - t1) * insOf(n0, b1, unit);
    if (t1 > 0) v += (1 - t0) * t1 * insOf(b0, n1, unit);
    if (t0 > 0 && t1 > 0) v += t0 * t1 * insOf(n0, n1, unit);
    return v;
  };
  // ---- noise tables over (angle, height): ledge break-up, buttress and flute wander.
  const nY = Math.ceil((H + L.topExtra + 50) / YSTEP) + 2;
  const ty0 = shape.baseY - 20;
  const brkT = new Float32Array((NPHI + 1) * nY);
  const wobT = new Float32Array((NPHI + 1) * nY);
  for (let j = 0; j < nY; j++) {
    const y = ty0 + j * YSTEP;
    for (let i = 0; i <= NPHI; i++) {
      const a = (i / NPHI) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      brkT[j * (NPHI + 1) + i] = 0.55 + 0.9 * (0.5 + 0.5 * nzN.simplex(ca * 3.1 + y / 23, sa * 3.1 + y / 7));
      wobT[j * (NPHI + 1) + i] = nzB.simplex(ca * 2 + y / 40, sa * 2 - y / 55);
    }
  }
  const tab2 = (T, pt, y) => {
    let v = (y - ty0) / YSTEP;
    if (v < 0) v = 0;
    else if (v > nY - 1.001) v = nY - 1.001;
    const j = Math.floor(v);
    const fy = v - j;
    const i = Math.floor(pt);
    const fx = pt - i;
    const o = j * (NPHI + 1) + i;
    return (T[o] * (1 - fx) + T[o + 1] * fx) * (1 - fy) + (T[o + NPHI + 1] * (1 - fx) + T[o + NPHI + 2] * fx) * fy;
  };

  // ---- columns.
  let gx0 = 0;
  let gz0 = 0;
  let gInv = 0;
  let gnx = 0;
  let gnz = 0;
  let col = new Float64Array(C_STRIDE);
  let colSet = new Uint8Array(1);
  let maxR = Infinity;
  const levels = dep.levels ?? [0.0, 0.2, 0.4, 0.6, 0.75, 0.88, 0.97];
  const topAt = (x, z) => {
    let t = shape.topY + 1.5 * nzN.simplex(x / 40, z / 40);
    // Broken top line: part of the top has lost its cap and stands a step lower.
    if (L.dropD > 0) t -= L.dropD * smoothstep(0.05, 0.16, nzB.simplex(x / L.dropS + 3.3, z / L.dropS - 1.7) + L.dropBias);
    const pins = shape.pins;
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i];
      const d = Math.hypot(x - p[0], z - p[1]);
      if (d < p[2]) t = Math.max(t, shape.topY + p[3] * smoothstep(p[2], p[2] * 0.55, d) * (1 - 0.2 * smoothstep(0, p[2], d)));
    }
    const rem = L.remnants;
    for (let i = 0; i < rem.length; i++) {
      const r = rem[i];
      const rad = r[2];
      const dx = x - r[0];
      const dz = z - r[1];
      if (Math.abs(dx) > rad * 1.6 || Math.abs(dz) > rad * 1.6) continue;
      const c = Math.cos(r[4]);
      const s = Math.sin(r[4]);
      const u = Math.abs(dx * c + dz * s) / rad;
      const v = Math.abs(-dx * s + dz * c) / (rad * 0.7);
      // Superellipse with a ragged edge: a block with its own vertical walls.
      const d = Math.pow(Math.pow(u, r[5]) + Math.pow(v, r[5]), 1 / r[5]) * rad + 2.5 * nzB.simplex(x / 9, z / 9);
      const k = 1 - smoothstep(rad - 1.2, rad, d);
      if (k > 0) t = Math.max(t, shape.topY + r[3] * k * (0.9 + 0.1 * nzB.simplex(x / 5, z / 5)));
    }
    return t;
  };
  const fillColumn = (o, x, z) => {
    const dx = x - spec.x;
    const dz = z - spec.z;
    const rr = Math.hypot(dx, dz);
    const phi = Math.atan2(dz, dx);
    col[o + C_RR] = rr;
    col[o + C_PHI] = phi;
    col[o + C_TOP] = topAt(x, z);
    // v2-props M1 6.1/6.2: block column of this point and the plane of its face; each block
    // has its own top (down only, 0.4 to capStep m): a stepped rim, notched against the sky.
    {
      const u0 = (dx * J0.dx + dz * J0.dz + J0.o) / J0.s;
      const u1 = (dx * J1.dx + dz * J1.dz + J1.o) / J1.s;
      col[o + C_B0] = u0;
      col[o + C_B1] = u1;
      if (blocksOn) {
        // Same ramp as the walls, so the rim steps are short vertical faces, not torn.
        const b0 = Math.floor(u0);
        const b1 = Math.floor(u1);
        const hb = hash(seedBk, b0, b1, 97) / 4294967296;
        const e = Math.min(0.5, rampW / Math.min(J0.s, J1.s));
        const edge = Math.min(u0 - b0, 1 - (u0 - b0), u1 - b1, 1 - (u1 - b1));
        col[o + C_TOP] -= (0.4 + (capStep - 0.4) * hb) * (hb < 0.15 ? 0.2 : 1) * smoothstep(0, e, edge);
      }
    }
    col[o + C_PLAN] = dep.angLerp(shape.plan, phi);
    col[o + C_YB] = dep.angLerp(shape.gBase, phi) + dep.angLerp(shape.talus, phi) + 3;
    col[o + C_FOFF] = strataY(x, 0, z) - L.f0;
    const cp = dx / (rr || 1);
    const sp = dz / (rr || 1);
    col[o + C_BAY] = L.bayD * smoothstep(0.15, 0.6, nzB.simplex(cp * L.bayK + 11, sp * L.bayK - 5));
    col[o + C_BUTT] = (phi / TAU) * nB + L.buttPh;
    col[o + C_FLUTE] = (phi / TAU) * fluteN;
    col[o + C_TERR] = NaN;
    col[o + C_APR] = NaN;
    col[o + C_RWALL] = dep.apronY ? dep.angLerp(shape.rWall, phi) : Infinity;
    col[o + C_FOOT] = encl ? dep.angLerp(encl[1], phi) * 1.03 + 8.5 : 0;
    for (let q = 0; q < 2; q++) {
      const J = joints[q];
      const u = (dx * J.dx + dz * J.dz + J.o) / J.s;
      const n = Math.round(u);
      const h = hash(J.seed, n, 0, 71) / 4294967296;
      // v2-props M1 6.1: about 35% of joint lines open as slots (the rest are block corners).
      col[o + C_J + q * 3] = h > 0.35 ? -1 : Math.abs(u - n) * J.s;
      col[o + C_J + q * 3 + 1] = h / 0.35;
      col[o + C_J + q * 3 + 2] = hash(J.seed, n, 1, 71) / 4294967296;
    }
    // Alcoves this column can meet (bit per alcove).
    let mask = 0;
    if (hasAlc) {
      const rBig = col[o + C_PLAN] * 1.45;
      for (let i = 0; i < nAlc; i++) {
        if (!alcOn[i]) continue;
        let dp = phi - L.alcoves[i][0];
        dp -= TAU * Math.round(dp / TAU);
        if (Math.abs(dp) * rBig <= L.alcoves[i][3] + 1 || Math.abs(dp) * rr <= L.alcoves[i][3] + 1) mask |= 1 << i;
      }
    }
    col[o + C_ALC] = mask;
    // Lower tiers of a wrap: how far the outline is pushed out at this angle (25-35 m waves).
    col[o + C_WARP] = encl ? 1.6 + 1.6 * nzB.simplex(cp * L.warpK - 7, sp * L.warpK + 2) : 0;
    // v2-props M1: tight shoulders (0.6-1.5 m; 2.4-3.9 m rounded every tier edge into wax).
    col[o + C_RHO] = encl ? SHOULDER + 0.45 * nzN.simplex(x / 17, z / 17) : 0;
    // Cover over the terrain: toward the footprint edge it dips under the ground, along a
    // line broken by noise (11 m and 4 m) instead of a ruled one.
    if (encl) {
      const fr = col[o + C_FOOT];
      col[o + C_DIP] = 10 * smoothstep(fr - 30, fr, rr + 5 * nzB.simplex(x / 11, z / 11) + 2 * nzN.simplex(x / 4.3, z / 4.3)) - 0.45 - 0.3 * nzB.simplex(x / 3.1, z / 3.1);
    }
    let pt = (phi / TAU) * NPHI;
    if (pt < 0) pt += NPHI;
    col[o + C_PHT] = Math.min(pt, NPHI - 1e-6);
  };
  const hash = dep.hash32 ?? ((seed, a, b, layer) => (Math.imul(seed ^ Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 7, 0x85ebca77) ^ Math.imul(layer, 0xc2b2ae3d), 0x2c1b3c6d) >>> 0));
  const colAt = (x, z) => {
    if (gInv > 0) {
      const i = Math.round((x - gx0) * gInv);
      const k = Math.round((z - gz0) * gInv);
      if (i >= 0 && k >= 0 && i < gnx && k < gnz) {
        const n = k * gnx + i;
        const o = n * C_STRIDE;
        if (!colSet[n]) {
          colSet[n] = 1;
          fillColumn(o, x, z);
        }
        return o;
      }
    }
    const o = col.length - C_STRIDE;
    fillColumn(o, x, z);
    return o;
  };
  const terrAt = (o, x, z) => {
    let h = col[o + C_TERR];
    if (h !== h) {
      h = heightAt(x, z);
      col[o + C_TERR] = h;
    }
    return h;
  };
  /** v2-props review 2: the talus apron surface under a column (cached per column). */
  const aprAt = (o, x, z) => {
    let h = col[o + C_APR];
    if (h !== h) {
      h = dep.apronY(col[o + C_PHI], col[o + C_RR], terrAt(o, x, z));
      col[o + C_APR] = h;
    }
    return h;
  };
  /**
   * v2-props review 2: outside the wall foot the rock stays under the apron. The slope-forming
   * pedestal (profileScale) runs out over the apron with a gentler, convex slope, so without
   * this it buried the apron, its fans and fallen blocks under a sanded rock cone, and its
   * toe stood 2-5 m over the ground beyond the collider (a camera there was inside rock).
   */
  const apronCap = (o, x, y, z, f) => {
    const rw = col[o + C_RWALL];
    const rr = col[o + C_RR];
    if (rr < rw - 1) return f;
    const ramp = Math.max(0, rw + 2.5 - rr) * 2.5;
    // The apron is never more than 1.2 m under the terrain: well below it the cap cannot bite
    // (no apron evaluation for the buried columns of the bottom rows).
    if (terrAt(o, x, z) - 1.9 - y + ramp >= f) return f;
    const lim = aprAt(o, x, z) - 0.7 - y + ramp;
    return lim < f ? lim : f;
  };
  // Enclosure tier tables: level heights.
  const floorY = shape.floor;
  const peak = Math.max(1, shape.peak);
  const nLev = levels.length;
  const levelR = (i, phi) => {
    const t = encl[i];
    const n = t.length;
    let v = (phi / TAU) * n;
    v -= Math.floor(v / n) * n;
    const a = Math.floor(v);
    const r = Math.max(t[a % n], t[(a + 1) % n]);
    return r > 0 ? r * 1.03 + 2.5 : 0;
  };

  /** One tier of the enclosure as a rounded slab: outline r, top yTop (+ shoulder). */
  const tierF = (r, rr, yTop, y, rho) => {
    const a = r - rr;
    const b = yTop + rho - y;
    if (a < rho && b < rho) return rho - Math.hypot(rho - a, rho - b);
    return a < b ? a : b;
  };

  const field = (x, y, z, rMaxY) => {
    const o = colAt(x, z);
    const rr = col[o + C_RR];
    const top = col[o + C_TOP];
    if (y > top + 3 || y < bot - 3) return Math.min(top - y, y - bot);
    if (rr > rMaxY + (encl ? DRESS_MAX : 0)) return Math.min(rMaxY - rr, top - y, y - bot);
    const phi = col[o + C_PHI];
    const pt = col[o + C_PHT];
    let hn = (y - shape.baseY) / H;
    hn = hn < 0 ? 0 : hn > 1 ? 1 : hn;
    let R = col[o + C_PLAN] * dep.profileScale(kind, hn);
    // Nothing changes below the talus top + 3 m (colliders and apron depend on it).
    const yb = col[o + C_YB];
    const lift = smoothstep(yb, yb + 4, y);
    const fOff = col[o + C_FOFF];
    const yS = y + fOff;
    const capHard = smoothstep(L.capBot - 0.5, L.capBot + 0.5, yS);
    if (lift > 0) {
      // Benches (stepped profile), measured in the section so steps follow the beds.
      R -= (insetAt(L, yS) - insetAt(L, yb + fOff)) * lift;
      // Undercut under the caprock lip and bays cut into the lip.
      if (yS > L.capBot - L.overD - 2) {
        R -= L.overhang * smoothstep(L.capBot - L.overD, L.capBot - 1.2, yS) * (1 - capHard) * lift;
        R -= col[o + C_BAY] * smoothstep(L.capBot - L.overD - 2, L.capBot - L.overD + 2, yS) * lift;
      }
    }
    const s85 = smoothstep(0.85, 1, hn);
    let f;
    const deep = R - rr > erosion * 1.5 + 12 + 26 * (1 + 1.5 * s85) && top - y > 3 && y - bot > 3;
    if (deep) {
      // Deep inside: no joint, recess, alcove or relief reaches here.
      if (!encl) return 3;
      f = 3;
    } else {
      let si = Math.round((yS - sy0) * 4);
      si = si < 0 ? 0 : si >= nS ? nS - 1 : si;
      const hm = hardT[si];
      const macro = hm > capHard ? hm : capHard;
      // Beds: units (5-25 m) recede by their filtered hardness; single beds only up close.
      R -= erosion * (1 - macro) * tab2(brkT, pt, y);
      if (fineBed > 0) R -= fineBed * (1 - fineT[si]) * (1 - capHard);
      const wob = tab2(wobT, pt, y);
      // v2-props M1 6.1: in cliff units the wall is block columns with flat faces (below);
      // the sinuous buttresses and fluting stay only in slope-forming units.
      const blockK = blocksOn && lift > 0 ? (0.5 + 0.5 * smoothstep(0.35, 0.65, macro)) * lift * (1 - 0.5 * capHard) : 0;
      // Buttresses in cliff units: recesses between ribs, deeper upward.
      if (lift > 0 && nB > 0 && blockK < 0.999) {
        const u = col[o + C_BUTT] + 0.18 * wob;
        const kq = Math.floor(u);
        const fr = Math.abs(u - kq - 0.5);
        const rib = smoothstep(0.32, 0.12, fr);
        let a = buttTab[((kq % nB) + nB) % nB];
        // Far LODs: deep enough to shade at 500 m.
        if (a > 2.5) a += (Math.max(a, 5.5) - a) * coarse;
        R -= a * (1 - rib) * smoothstep(0.35, 0.65, macro) * (0.7 + 0.3 * hn) * lift * (1 - 0.6 * capHard) * (1 - blockK);
      }
      // Vertical fluting.
      if (fluteA > 0) {
        const tf = col[o + C_FLUTE] + 0.15 * wob;
        R -= fluteA * Math.pow(Math.abs(Math.sin(Math.PI * tf)), 0.6) * smoothstep(0.05, 0.2, hn) * (1 - 0.8 * blockK);
      }
      f = R - rr;
      if (blockK > 0) {
        // Each block column retreats by its own amount per cliff unit (0.6 m .. blockMax),
        // its face a plane (the block's outward direction), meeting its neighbours at sharp
        // vertical corners on the joint lines. Never outside the old wall (min with it).
        f -= blockInsY(o, si) * blockK;
      }
      // Joint slots (V-shaped in plan). The part of a slot narrower than 1.3 cells is not cut:
      // the mesh would turn it into teeth.
      for (let q = 0; q < 2; q++) {
        const d = col[o + C_J + q * 3];
        if (d < 0) continue;
        const h = col[o + C_J + q * 3 + 1];
        const h2 = col[o + C_J + q * 3 + 2];
        const start = h2 < 0.4 ? 0 : 0.15 + 0.6 * h2;
        if (hn < start) continue;
        const w0 = (0.8 + 3.5 * h * h) * (1 + 0.8 * smoothstep(0.8, 1, hn)) * (kind === 'spire' ? 0.6 : 1);
        let depth = (4 + 22 * h2) * (1 + 1.5 * s85);
        const inner = R - depth;
        // v2-props M1 6.2: a slot the mesh cannot hold is widened to 1.5 cells and made
        // shallower, not dropped, so far LODs keep the same notches in the skyline.
        let wq = w0;
        if (wq < 1.5 * cell) {
          depth *= 0.4 + 0.6 * (wq / (1.5 * cell));
          wq = 1.5 * cell;
        }
        if (depth < 1.5 * cell) depth = 1.5 * cell;
        const w = wq + Math.max(0, rr - inner) * 0.35;
        const v = Math.max(d - w * 0.5, R - depth - rr);
        if (v < f) f = v;
      }
      // Alcoves: flat floor, arched roof, cut into the wall.
      const mask = col[o + C_ALC];
      if (mask !== 0) {
        for (let i = 0; i < nAlc; i++) {
          if (!(mask & (1 << i))) continue;
          const A = L.alcoves[i];
          const v = yS - A[1];
          const ah = A[2];
          if (v < -1 || v > ah + 1) continue;
          let dp = phi - A[0];
          dp -= TAU * Math.round(dp / TAU);
          const t = dp * R;
          const hw = A[3];
          if (Math.abs(t) > hw + 1) continue;
          const depth = A[4] + (Math.max(A[4], Math.min(8, 1.5 * cell)) - A[4]) * coarse;
          const inn = R - rr;
          const qq = Math.sqrt((t / hw) ** 2 + (Math.max(0, inn) / depth) ** 2 + (Math.max(0, v) / ah) ** 2);
          const dA = Math.max((qq - 1) * Math.min(depth, hw, ah) * 0.7, -v);
          if (dA < f) f = dA;
        }
      }
      f = Math.min(f, top - y, y - bot);
      // Ridged relief, band-limited to the cell size.
      if (f < noiseBand && f > -noiseBand) {
        const n1 = vnoise3(x / 7.5, y / 5.5, z / 7.5, seedN);
        // (Lower on block faces: the round lumps made cliffs look melted.)
        f += (1.1 - 0.7 * blockK) * (0.35 - Math.abs(n1));
        if (fineK > 0) f += 0.35 * fineK * vnoise3(x / 2.7, y / 2.2, z / 2.7, seedN + 7);
      }
    }
    if (!encl) return dep.apronY ? apronCap(o, x, y, z, f) : f;
    // ---- Wraps: never inside the heightfield butte.
    const rel = (y - floorY) / peak;
    const topRel = levels[nLev - 1] + 0.08;
    if (rel <= 0.2) {
      // The foot is unchanged: colliders and the apron read it.
      const e = levelR(1, phi) - rr;
      return dep.apronY ? apronCap(o, x, y, z, f > e ? f : e) : f > e ? f : e;
    }
    // Above its foot the butte's lower tiers are rock too: each tier of the enclosure is a
    // slab whose outline is pushed out by ribs, hard beds and a battered base (always outward,
    // so the terrain stays inside), with a rounded shoulder at its top edge instead of a ruled
    // corner. A cover over the terrain surface itself stays as the safety net.
    let li = 0;
    while (li + 1 < nLev && levels[li + 1] < rel) li++;
    const rho = col[o + C_RHO];
    const dressK = lift * smoothstep(0.2, 0.2 + 5 / peak, rel);
    let e = -1e3;
    // (Skipped well inside the tier when the point is already rock: only the sign matters there.)
    if (rel < topRel + (rho + 1) / peak && !(f > 0 && levelR(li, phi) - rr > rho + 4)) {
      let si = Math.round((yS - sy0) * 4);
      si = si < 0 ? 0 : si >= nS ? nS - 1 : si;
      const wob = tab2(wobT, pt, y);
      const u = col[o + C_BUTT] * 1.37 + 0.2 * wob;
      const fr = Math.abs(u - Math.floor(u) - 0.5);
      // v2-props M1 6.1: the tiers are block columns too: each block stands out by its own
      // amount (0.8-3.5 m, always outward), flat between sharp steps on the joint lines.
      const ribs = blocksOn
        ? 0.5 * col[o + C_WARP] + 0.8 + (blockMax + 1.2 - blockInsY(o, si)) * 0.45
        : col[o + C_WARP] + 2.4 * smoothstep(0.34, 0.1, fr) + (fluteA > 0 ? 0.6 * fluteA * Math.abs(Math.sin(Math.PI * (col[o + C_FLUTE] + 0.15 * wob))) : 0);
      const beds = Math.min(3, erosion * 0.45) * hardT[si] * tab2(brkT, pt, y);
      for (let q = li; q >= li - 1 && q >= 1; q--) {
        let r = levelR(q, phi);
        if (r <= 0) continue;
        const yBase = floorY + levels[q] * peak;
        const yTop = q + 1 < nLev ? floorY + levels[q + 1] * peak : floorY + topRel * peak;
        if (y > yTop + rho + 1) continue;
        if (q === nLev - 1) r = (r - 2.5) * Math.max(0, 1 - Math.max(0, rel - levels[q]) / 0.08) + 2.5;
        const tierH = yTop - yBase;
        // Battered base on the upper tiers (a slope-forming foot standing on the terrace below).
        // (v2-props: the first tier too, so it does not stand over its foot as a thin sheet.)
        const batter = q >= 1 ? Math.min(6, 0.45 * tierH) * Math.pow(Math.max(0, 1 - (y - yBase) / (0.7 * tierH)), 1.6) : 0;
        r = Math.min(r + (ribs + beds + batter) * dressK, maxR);
        const v = tierF(r, rr, yTop, y, rho);
        if (v > e) e = v;
      }
    }
    if (e > f) f = e;
    // Cover over the terrain surface (the terrain mesh interpolates cliffs over its cells).
    // Toward the footprint edge it dips under the terrain along a ragged line.
    const footR = col[o + C_FOOT];
    if (rr < footR) {
      const cov = Math.min(terrAt(o, x, z) + clr - col[o + C_DIP] - y, (rel - 0.2) * peak);
      if (cov > f) f = cov;
    }
    return dep.apronY ? apronCap(o, x, y, z, f) : f;
  };
  /**
   * Tell the field which grid it will be sampled on (enables the per-column cache).
   * @param {{x0: number, z0: number, nx: number, nz: number, c: number}} grid
   */
  field.setGrid = (grid) => {
    gx0 = grid.x0;
    gz0 = grid.z0;
    gInv = 1 / grid.c;
    gnx = grid.nx;
    gnz = grid.nz;
    col = new Float64Array((gnx * gnz + 1) * C_STRIDE);
    colSet = new Uint8Array(gnx * gnz);
    maxR = Math.min(grid.nx, grid.nz) * grid.c * 0.5 - 2 * grid.c;
    return field;
  };
  return field;
}

// ---------------------------------------------------------------------------------------
// Mesh clean-up (P1a)

/**
 * Flip quads whose winding disagrees with the field normals and drop loose pieces. Kept:
 * the largest connected piece, and any other piece of `minTris` triangles or more that
 * stands on the ground (`grounded` true for one of its vertices: a detached pillar). A piece
 * that hangs in the air is dropped whatever its size. Works in place on `net.index`
 * (returns the net with a shortened index).
 * @param {{position: Float32Array, normal: Float32Array, index: Uint32Array, count: number}} net
 * @param {number} [minTris]
 * @param {(x: number, y: number, z: number) => boolean} [grounded] without it every piece of
 *   `minTris` or more is kept
 */
export function cleanFormationNet(net, minTris = 40, grounded) {
  const { position: p, normal: n } = net;
  const idx = net.index;
  const nt = idx.length / 3;
  // Winding.
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    const ux = p[b * 3] - p[a * 3];
    const uy = p[b * 3 + 1] - p[a * 3 + 1];
    const uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3];
    const vy = p[c * 3 + 1] - p[a * 3 + 1];
    const vz = p[c * 3 + 2] - p[a * 3 + 2];
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    const mx = n[a * 3] + n[b * 3] + n[c * 3];
    const my = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1];
    const mz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2];
    if (fx * mx + fy * my + fz * mz < 0) {
      idx[t * 3 + 1] = c;
      idx[t * 3 + 2] = b;
    }
  }
  // Components (union-find over vertices).
  const parent = new Int32Array(net.count);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let t = 0; t < nt; t++) {
    const a = find(idx[t * 3]);
    const b = find(idx[t * 3 + 1]);
    const c = find(idx[t * 3 + 2]);
    if (a !== b) parent[b] = a;
    const a2 = find(a);
    if (a2 !== find(c)) parent[find(c)] = a2;
  }
  const size = new Int32Array(net.count);
  for (let t = 0; t < nt; t++) size[find(idx[t * 3])]++;
  let main = -1;
  for (let i = 0; i < net.count; i++) if (size[i] > 0 && (main < 0 || size[i] > size[main])) main = i;
  // Pieces that touch the ground.
  let onGround = null;
  if (grounded) {
    onGround = new Uint8Array(net.count);
    for (let i = 0; i < net.count; i++) {
      const r = find(i);
      if (r === main || onGround[r] || size[r] < minTris) continue;
      if (grounded(p[i * 3], p[i * 3 + 1], p[i * 3 + 2])) onGround[r] = 1;
    }
  }
  let q = 0;
  for (let t = 0; t < nt; t++) {
    const r = find(idx[t * 3]);
    if (r !== main && (size[r] < minTris || (onGround && !onGround[r]))) continue;
    idx[q++] = idx[t * 3];
    idx[q++] = idx[t * 3 + 1];
    idx[q++] = idx[t * 3 + 2];
  }
  net.index = idx.slice(0, q);
  return net;
}

// ---------------------------------------------------------------------------------------
// Per-vertex look (occlusion that reads at distance, height above the visible ground)

/**
 * Adjust the baked `aRockAO` of a formation's wall mesh (in place):
 *  - a shadow band under the caprock lip and dark alcove interiors, written as occlusion, so
 *    both read at 500 m where the mesh is too coarse to carve them;
 *  - general crevice occlusion eased on coarse LODs (it turned into soot smudges);
 *  - near the foot, the height above the ground the player sees (the talus apron), so the
 *    sand bank of the shader sits on the line where rock meets apron.
 * @param {any} shape FormationShape
 * @param {{position: Float32Array, normal: Float32Array, count: number, grid: {c: number}}} net
 * @param {Float32Array} ao aRockAO, 4 per vertex
 * @param {{world: object, skirtSurfaceY: Function, angLerp: Function}} dep
 * @returns {Float32Array} ao
 */
export function formationVertexLook(shape, net, ao, dep) {
  const L = shape.look;
  if (!L) return ao;
  const { spec } = shape;
  const p = net.position;
  const n = net.normal;
  const c = net.grid.c;
  const coarse = smoothstep(2.2, 4, c);
  const occK = 1 - 0.45 * coarse;
  const alc = L.alcoves;
  for (let v = 0; v < net.count; v++) {
    const x = p[v * 3];
    const y = p[v * 3 + 1];
    const z = p[v * 3 + 2];
    const dx = x - spec.x;
    const dz = z - spec.z;
    const rr = Math.hypot(dx, dz);
    const phi = Math.atan2(dz, dx);
    const yS = y + strataY(x, 0, z) - L.f0;
    let occ = ao[v * 4] * occK;
    const wall = 1 - smoothstep(0.45, 0.8, n[v * 3 + 1]);
    // Shadow line under the cap.
    if (yS > L.capBot - L.overD - 1 && yS < L.capBot + 1) {
      const band = smoothstep(L.capBot - L.overD - 1, L.capBot - 1.5, yS) * (1 - smoothstep(L.capBot - 0.6, L.capBot + 0.8, yS));
      occ = Math.max(occ, 0.55 * band * wall);
    }
    for (let i = 0; i < alc.length; i++) {
      const A = alc[i];
      const vv = yS - A[1];
      if (vv < -0.5 || vv > A[2]) continue;
      let dp = phi - A[0];
      dp -= TAU * Math.round(dp / TAU);
      const t = (dp * rr) / A[3];
      if (t < -1 || t > 1) continue;
      const q = t * t + (Math.max(0, vv) / A[2]) ** 2;
      if (q < 1) occ = Math.max(occ, 0.85 * (1 - q * q) * wall);
    }
    ao[v * 4] = occ;
    // Height above the apron surface for vertices near it.
    if (dep) {
      const ri = dep.angLerp(shape.rIn, phi);
      const ro = dep.angLerp(shape.rOut, phi);
      if (rr < ro + 2) {
        const t = clamp01((rr - ri) / Math.max(1, ro - ri));
        const est = dep.angLerp(shape.gBase, phi) + dep.angLerp(shape.talus, phi) * Math.pow(1 - t, 1.8);
        if (y - est < 7) {
          const g = dep.skirtSurfaceY(dep.world, shape, phi, Math.max(rr, ri));
          ao[v * 4 + 2] = Math.max(0, y - g) + 1;
        }
      }
    }
  }
  return ao;
}

/**
 * v2-props review 2 (M1 crease normals): split the shading where the surface folds by more
 * than `deg` degrees. Surface nets give every vertex the field gradient, which rounds each
 * block edge and tier shoulder over a whole cell (the "melted wax" look at 6-60 m). A
 * triangle whose face normal is more than `deg` from one of its corners' normals gets its
 * own copy of that corner; copies on the same side of the fold are shared and take the
 * area-weighted mean of their faces' normals. Pure; returns a new net (same fields).
 * @param {{position: Float32Array, normal: Float32Array, index: Uint32Array, count: number}} net
 * @param {number} [deg]
 */
export function splitCreases(net, deg = 50) {
  const g = splitCreasesSliced(net, deg);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/** `splitCreases` as a generator (yields every 0.6 ms; formation builds are sliced). */
export function* splitCreasesSliced(net, deg = 50) {
  let t0 = performance.now();
  const p = net.position;
  const n = net.normal;
  const idx = net.index;
  const cosMin = Math.cos((deg * Math.PI) / 180);
  const nt = idx.length / 3;
  /** @type {Map<number, number[]>} vertex -> copies */
  const copies = new Map();
  const extra = []; // [src, nx, ny, nz] per copy (normal sums)
  const out = new Uint32Array(idx.length);
  let nc = net.count;
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    const ux = p[b * 3] - p[a * 3];
    const uy = p[b * 3 + 1] - p[a * 3 + 1];
    const uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3];
    const vy = p[c * 3 + 1] - p[a * 3 + 1];
    const vz = p[c * 3 + 2] - p[a * 3 + 2];
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    const fl = Math.hypot(fx, fy, fz);
    for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k];
      out[t * 3 + k] = v;
      if (fl < 1e-9) continue;
      const d = (n[v * 3] * fx + n[v * 3 + 1] * fy + n[v * 3 + 2] * fz) / fl;
      if (d >= cosMin) continue;
      let list = copies.get(v);
      if (!list) {
        list = [];
        copies.set(v, list);
      }
      let use = -1;
      for (const ci of list) {
        const e = (ci - net.count) * 4;
        const l = Math.hypot(extra[e + 1], extra[e + 2], extra[e + 3]) || 1;
        if ((extra[e + 1] * fx + extra[e + 2] * fy + extra[e + 3] * fz) / (l * fl) > 0.8) {
          use = ci;
          break;
        }
      }
      if (use < 0) {
        use = nc++;
        list.push(use);
        extra.push(v, 0, 0, 0);
      }
      const e = (use - net.count) * 4;
      extra[e + 1] += fx;
      extra[e + 2] += fy;
      extra[e + 3] += fz;
      out[t * 3 + k] = use;
    }
    if ((t & 1023) === 0 && performance.now() - t0 > 0.6) {
      yield;
      t0 = performance.now();
    }
  }
  if (nc === net.count) return net;
  const pos = new Float32Array(nc * 3);
  const nor = new Float32Array(nc * 3);
  pos.set(p.subarray(0, net.count * 3));
  nor.set(n.subarray(0, net.count * 3));
  for (let i = net.count; i < nc; i++) {
    const e = (i - net.count) * 4;
    const s = extra[e];
    pos[i * 3] = p[s * 3];
    pos[i * 3 + 1] = p[s * 3 + 1];
    pos[i * 3 + 2] = p[s * 3 + 2];
    const l = Math.hypot(extra[e + 1], extra[e + 2], extra[e + 3]) || 1;
    nor[i * 3] = extra[e + 1] / l;
    nor[i * 3 + 1] = extra[e + 2] / l;
    nor[i * 3 + 2] = extra[e + 3] / l;
  }
  return { ...net, position: pos, normal: nor, index: out, count: nc };
}
