/**
 * Deterministic desert heightfield. PURE module: no three.js, no DOM. Imported by the main
 * thread, the terrain worker and Vitest.
 *
 * Geological model, per point:
 *   floor    base ground level (blended per region, plus broad undulation)
 *   dune     wind-shaped sand on top of the floor (linear seif ridges, transverse ridges,
 *            star dunes) built from asymmetric profiles: gentle windward slope, ~30 degree
 *            slip face downwind, sharp crest, flat interdune corridors
 *   rock     bedrock surface (buttes, mesas, canyon plateaus, basin walls, plinths, the
 *            First Camp shelf)
 *   height = smooth max(rock, floor + dune); the surface is rock where bedrock is exposed.
 *
 * Coordinates: metres, x east, z south (north is -z), y up. First Camp at the origin.
 * All per-call functions are allocation-free.
 * @module world/heightfield
 */
import { createNoise } from '../core/noise.js';
import { hash2, createRng } from '../core/rng.js';
import { REGIONS, REGION_COUNT, REGION_INDEX, REGION_CENTERS, regionWeights } from './regions.js';
import { SITE_GUARDS } from './terrainLook/siteGuards.js';

export { REGIONS, REGION_COUNT, REGION_INDEX } from './regions.js';

/** World seed (ctx.world.seed). */
export const WORLD_SEED = 0x5a4d7a1e;
/** Half size of the charted square, metres. */
export const CHART_HALF = 6000;
/** Prevailing wind, unit vector in the xz plane (direction the wind blows towards). */
export const PREVAILING_WIND = Object.freeze({ x: Math.cos(0.5236), z: Math.sin(0.5236) });
/** Water surface height of the oasis lake in Tharn Hollow, metres. */
export const WATER_LEVEL = -83;
/** Maximum distance rockDistance() searches, metres. */
export const ROCK_SEARCH_MAX = 600;

const N = createNoise(WORLD_SEED);
const N2 = createNoise(WORLD_SEED ^ 0x2c1b3c6d);
const SEED_LIN = 0x1f123bb5;
const SEED_TRANS = 0x3b9a73c9;
const SEED_STAR = 0x6a09e667;
const SEED_BUTTE = 0x510e527f;

const WX = PREVAILING_WIND.x;
const WZ = PREVAILING_WIND.z;

// Dune profile constants. Windward: A*s^WIND_EXP over WIND_RATIO*A metres (about 14 degrees
// at the crest). Lee (slip face): A*(1-s)^LEE_EXP over LEE_RATIO*A metres (about 30 degrees).
const WIND_EXP = 1.35;
const WIND_RATIO = 5.2;
const LEE_EXP = 1.15;
const LEE_RATIO = LEE_EXP / Math.tan((30 * Math.PI) / 180);

// Per-region parameters, indexed by region index:
//   erg, kessamir, saltglass, ribs, ashen, narrows, tharn, emberfall
const FLOOR_BASE = [0, 30, -4, 2, 8, 12, 0, 4];
const FLOOR_NOISE = [1, 1, 0.03, 1, 0.6, 0.4, 0, 1];
const LIN_AMP = [0, 0, 0, 0, 0, 0, 0, 38]; // erg amplitude is added by distance below
const T1_AMP = [10, 2.2, 0, 3, 4.5, 0, 2.5, 7]; // wavelength 150 m
const T2_AMP = [0, 0, 0, 16, 0, 0, 0, 10]; // wavelength 290 m
const T4_AMP = [17, 0, 0, 4, 0, 0, 0, 12]; // wavelength 560 m (erg megaridges)
const T3_AMP = [3.5, 1.2, 0, 1.4, 1.2, 2.2, 1, 1.5]; // wavelength 55 m
// Continuous low-relief sand sheet under the dunes (fills the interdune corridors), metres.
const SHEET_AMP = [4.5, 0.8, 0, 2.5, 1, 0.6, 1, 3.5];
const STAR_AMP = [72, 0, 0, 26, 0, 0, 0, 62];
// Lag gravel region base (look-terrain T3): erg, kessamir, saltglass, ribs, ashen, narrows, tharn, emberfall.
const LAG_BASE = [0.25, 0.7, 0, 0.35, 0.6, 0.5, 0.3, 0.2];
const STAR_PROB = [0.45, 0, 0, 0.22, 0, 0, 0, 0.62];
const SALT_R = REGION_INDEX.saltglass;
const RED_R = REGION_INDEX.emberfall;
const DARK_R = REGION_INDEX.ashen;
const THARN_R = REGION_INDEX.tharn;

// Tharn Hollow basin.
const THARN_X = REGION_CENTERS[THARN_R].x;
const THARN_Z = REGION_CENTERS[THARN_R].z;
const THARN_RADIUS = 1350;
const THARN_DEPTH = 81; // a whole number of 9 m terraces

const W = new Float64Array(REGION_COUNT);
const W_STAR = new Float64Array(REGION_COUNT);

/**
 * Terrain sample written by sampleTerrain(). Overwritten on every call: copy what you keep.
 */
export const TERRAIN_SAMPLE = {
  /** final ground height */ h: 0,
  /** floor + dunes */ sandTop: 0,
  /** bedrock surface height */ rock: 0,
  /** base floor height */ floor: 0,
  /** dune height above floor */ dune: 0,
  /** salt crust amount 0..1 */ salt: 0,
  /** red sand amount (Emberfall) 0..1 */ red: 0,
  /** dark basalt amount (Ashen Stair) 0..1 */ dark: 0,
  /** Tharn Hollow weight 0..1 */ tharn: 0,
  /** dominant region index */ region: 0,
  /** I1 (v2-terrain D6): continuous dune form size, metres: the greatest over the layers of amplitude x a smooth window over that dune's crest and lee x the nesting masks. Zibars (< 1.8 m) add nothing. */ form: 0,
  /** v2-terrain D6: slip-face weight 0..1 (1 where the profile's own lee slope is above 0.5) */ lee: 0,
  /** I1: dune height above the sand sheet, metres */ relief: 0,
  /** I1: how tall the dunes of this area are (m), whatever the position on them */ pot: 0,
  /** lag-gravel region weight 0..1 (look-terrain T3) */ lag: 0,
};

// ---------------------------------------------------------------------------------------
// Small helpers

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0, e1, v) {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Polynomial smooth maximum with blend width k. */
function smax(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

/**
 * Stepped strata: benches with risers occupying `sharp` of each step.
 * @param {number} h
 * @param {number} step
 * @param {number} sharp 0..1
 */
function terrace(h, step, sharp) {
  const k = h / step;
  const f = Math.floor(k);
  const t = clamp01((k - f - (1 - sharp)) / sharp);
  return (f + t * t * (3 - 2 * t)) * step;
}

/**
 * Set by duneProfile(): how much smaller dune layers may ride on this point of the profile
 * (0 on the slip face, 1 away from it). Slip faces are smooth sand at the angle of repose, so
 * superimposed dunes fade out over the upper windward slope, vanish on the slip face and
 * grow back beyond its toe. Continuous in u, and 1 at both cell ends, so it never creates a
 * step. Fading over the windward approach also keeps summed slopes under the repose angle.
 */
let profileMask = 1;
/** Set by duneProfile(): the amplitude it was called with (I1 form data). */
let profileA = 0;
/** Set by every profile: smooth 0..1 window over the crest and lee (v2-terrain D6 form). */
let profileW = 0;
/** Set by every profile: slip-face weight 0..1 at u (v2-terrain D6 S.lee). */
let profileLee = 0;

/**
 * Asymmetric dune cross-section. u: metres across the cell (0..lambda), crest at xc,
 * amplitude A. Zero outside [xc - windward, xc + lee]. Also writes profileMask.
 */
function duneProfileV1(u, xc, A, lambda) {
  profileMask = 1;
  profileA = A;
  profileW = 0;
  profileLee = 0;
  if (A <= 0) return 0;
  return profileCore(u, xc, A, lambda, WIND_RATIO * A, LEE_RATIO * A, 0);
}

/**
 * Heightfield revision (look-terrain T1b: small dunes became rounded swells). Any stored
 * survey or bake of heights should key on it.
 */
export const HEIGHTFIELD_REV = 3;
/** Small-dune windward stretch gain (T1b). Lower it, never raise the 2 m limit, if tests fail. */
const KW_GAIN = 0.8;
/** False while the module freezes the camp and beacon sites (they use the V1 profile). */
let profileV2 = false;
/** v2-terrain: revision 3 layers outside the site guards (set after the sites are frozen). */
let profileV3 = false;
/**
 * Height change still allowed at this point (metres): the V2 profiles of all layers together
 * never move the ground more than this from V1 (sampleTerrain resets it per sample).
 */
const PROFILE_BUDGET = 1.65;
let profileBudget = PROFILE_BUDGET;

/**
 * Dune cross-section (T1b). Dunes of 6 m and more are the V1 profile exactly. Smaller ones
 * get a longer windward ramp, a gentler lee (no slip face under 2.5 m) and a rounded crest,
 * so they read as swells rather than kerbs.
 */
function duneProfile(u, xc, A, lambda) {
  if (!profileV2 || A >= 6) return duneProfileV1(u, xc, A, lambda);
  profileMask = 1;
  profileA = A;
  profileW = 0;
  profileLee = 0;
  if (A <= 0) return 0;
  const kw = 1 + KW_GAIN * (1 - smoothstep(1.2, 6, A));
  const kl = 1 + 1.2 * (1 - smoothstep(2.5, 5, A));
  const ww = Math.min(WIND_RATIO * A * kw, xc);
  const wl = Math.max(Math.min(LEE_RATIO * A * kl, lambda - 0.5 - xc), LEE_RATIO * A);
  const rc = 0.12 * ww * (1 - smoothstep(2.5, 6, A));
  const v2 = profileCore(u, xc, A, lambda, ww, wl, rc);
  const v1 = profileSide(u, xc, A, WIND_RATIO * A, LEE_RATIO * A);
  let d = v2 - v1;
  if (d > profileBudget) d = profileBudget;
  else if (d < -profileBudget) d = -profileBudget;
  profileBudget -= Math.abs(d);
  return v1 + d;
}

const GUARD_N = SITE_GUARDS.length;
const GUARD_X = new Float64Array(SITE_GUARDS.map((p) => p[0]));
const GUARD_Z = new Float64Array(SITE_GUARDS.map((p) => p[1]));
const GUARD_IN = 150;
const GUARD_OUT = 260;

// Coarse grid of cells that lie within GUARD_OUT of some guard (fast path elsewhere).
const GUARD_CELL = 128;
const GUARD_GRID_HALF = 64; // cells each way: covers +-8.2 km
const GUARD_GRID = new Uint8Array((2 * GUARD_GRID_HALF) * (2 * GUARD_GRID_HALF));
for (let i = 0; i < SITE_GUARDS.length; i++) {
  const r = GUARD_OUT + GUARD_CELL;
  const c0 = Math.floor((SITE_GUARDS[i][0] - r) / GUARD_CELL);
  const c1 = Math.floor((SITE_GUARDS[i][0] + r) / GUARD_CELL);
  const r0 = Math.floor((SITE_GUARDS[i][1] - r) / GUARD_CELL);
  const r1 = Math.floor((SITE_GUARDS[i][1] + r) / GUARD_CELL);
  for (let rz = r0; rz <= r1; rz++) {
    for (let cx = c0; cx <= c1; cx++) {
      const gx = cx + GUARD_GRID_HALF;
      const gz = rz + GUARD_GRID_HALF;
      if (gx >= 0 && gz >= 0 && gx < 2 * GUARD_GRID_HALF && gz < 2 * GUARD_GRID_HALF) GUARD_GRID[gz * 2 * GUARD_GRID_HALF + gx] = 1;
    }
  }
}

/** 0 within GUARD_IN of a placed site (V1 heights there), 1 beyond GUARD_OUT. */
function siteGuard(x, z) {
  const gx = Math.floor(x / GUARD_CELL) + GUARD_GRID_HALF;
  const gz = Math.floor(z / GUARD_CELL) + GUARD_GRID_HALF;
  if (gx >= 0 && gz >= 0 && gx < 2 * GUARD_GRID_HALF && gz < 2 * GUARD_GRID_HALF && GUARD_GRID[gz * 2 * GUARD_GRID_HALF + gx] === 0) return 1;
  let d2 = GUARD_OUT * GUARD_OUT;
  for (let i = 0; i < GUARD_N; i++) {
    const dx = x - GUARD_X[i];
    if (dx > GUARD_OUT || dx < -GUARD_OUT) continue;
    const dz = z - GUARD_Z[i];
    const e = dx * dx + dz * dz;
    if (e < d2) d2 = e;
  }
  return d2 >= GUARD_OUT * GUARD_OUT ? 1 : smoothstep(GUARD_IN, GUARD_OUT, Math.sqrt(d2));
}

function profileSide(u, xc, A, ww, wl) {
  if (u <= xc) {
    const s = (u - (xc - ww)) / ww;
    return s <= 0 ? 0 : A * Math.pow(s, WIND_EXP);
  }
  const s = (u - xc) / wl;
  return s >= 1 ? 0 : A * Math.pow(1 - s, LEE_EXP);
}

function profileCore(u, xc, A, lambda, ww, wl, rc) {
  // Masks and the crest / slip zone keep the V1 lengths: a longer mask would erase whole
  // smaller dunes riding on the lee (height changes over the T1b 2 m limit).
  const mww = WIND_RATIO * A;
  const mwl = LEE_RATIO * A;
  const toe = xc + mwl;
  // v2-terrain D6: a smooth window over crest and lee (V1 lengths) instead of a boolean zone.
  {
    const tail = Math.min(1.2 * mwl, Math.max(lambda - toe, 1e-3));
    profileW = u <= xc ? smoothstep(xc - 0.5 * mww, xc - 0.15 * mww, u) : 1 - smoothstep(toe, toe + tail, u);
    profileW *= smoothstep(1.6, 2.4, A);
    // Slip face: the V1 lee A (1 - s)^LEE_EXP over mwl is steeper than 0.5 near the brink.
    if (u > xc && u < toe && wl === mwl) {
      const sl = (A * LEE_EXP * Math.pow(Math.max(1 - (u - xc) / mwl, 1e-6), LEE_EXP - 1)) / mwl;
      profileLee = smoothstep(0.45, 0.55, sl);
    }
  }
  // Only dunes big enough to have a real slip face suppress the smaller layers.
  const strength = smoothstep(1.5, 6, A);
  let m;
  if (u <= xc) {
    const rw = Math.min(0.5 * mww, xc);
    m = 1 - smoothstep(xc - rw, xc, u);
  } else if (u < toe) {
    m = 0;
  } else {
    const ra = Math.min(0.6 * mwl + 10, lambda - toe);
    m = ra > 0 ? smoothstep(toe, toe + ra, u) : 1;
  }
  profileMask = 1 - (1 - m) * strength;
  if (rc > 0 && u > xc - rc && u < xc + rc) {
    // Rounded crest: quadratic Bezier between the profile at xc -+ rc, control point where
    // the two side tangents meet the crest line (C0, near C1).
    const x0 = xc - rc;
    const x2 = xc + rc;
    const y0 = profileSide(x0, xc, A, ww, wl);
    const y2 = profileSide(x2, xc, A, ww, wl);
    const s0 = (A * WIND_EXP * Math.pow((x0 - (xc - ww)) / ww, WIND_EXP - 1)) / ww;
    const s2 = (-A * LEE_EXP * Math.pow(Math.max(1 - rc / wl, 0), LEE_EXP - 1)) / wl;
    const yc = Math.min(A, 0.5 * (y0 + s0 * rc + y2 - s2 * rc));
    const t = (u - x0) / (2 * rc);
    return (1 - t) * (1 - t) * y0 + 2 * t * (1 - t) * yc + t * t * y2;
  }
  return profileSide(u, xc, A, ww, wl);
}

// ---------------------------------------------------------------------------------------
// v2-terrain D1: small dunes fill their cell (revision 3)

/** Angle of repose, tan(32 degrees). */
const REPOSE = Math.tan((32 * Math.PI) / 180);
/** Brink offset downwind of the crest, as a fraction of the stoss length. */
const BRINK_F = 0.04;
/** Apron (parabolic toe) starts at this fraction of the dune height. */
const APRON_F = 0.22;

/** Stoss curve: 0 at s = 0 with zero slope, 1 at s = 1 with zero slope (round crest). */
function stossCurve(s) {
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  return Math.pow(s * s * (3 - 2 * s), 0.85);
}
const HB = stossCurve(1 - BRINK_F);
/** Slip lee length per metre of height (face plus apron), brink offset excluded. */
const SLIP_K = (HB - APRON_F + 2 * APRON_F) / REPOSE;
/** Zibar lee length per metre of height (mirrored stoss, greatest slope about 0.21). */
const ZIBAR_K = 7;

/** Slip-face weight of the lee by height: 0 under 1.8 m (zibar), 1 over 3.2 m. */
function slipBlend(A) {
  return smoothstep(1.8, 3.2, A);
}

/**
 * Lee length of a V3 dune of height A whose stoss is Ls long.
 * @param {number} A
 * @param {number} Ls
 */
function leeLengthV3(A, Ls) {
  const t = slipBlend(A);
  return (1 - t) * ZIBAR_K * A + t * (BRINK_F * Ls + SLIP_K * A);
}

/**
 * Revision 3 dune cross-section (D1). The stoss runs from xc - Ls to the crest xc, the lee
 * from xc to xc + wl. Zibars (A < 1.8 m) have a mirrored round lee; dunes over 3.2 m have a
 * round crest, a sharp brink 0.04 Ls downwind of it, a straight face at the angle of repose
 * down to 22% of A and a parabolic apron with zero slope at the toe. Writes profileMask,
 * profileA, profileW (form window) and profileLee (slip-face weight).
 */
function duneProfileV3(u, xc, A, Ls, wl, ext = 0) {
  profileA = A;
  profileMask = 1;
  profileW = 0;
  profileLee = 0;
  if (A <= 0 || Ls <= 0) return 0;
  const strength = smoothstep(1.5, 6, A);
  const formK = smoothstep(1.6, 2.4, A);
  if (u <= xc) {
    const s = (u - (xc - Ls)) / Ls;
    if (s <= 0) return 0;
    profileMask = 1 - smoothstep(xc - 0.5 * Ls, xc, u) * strength;
    profileW = smoothstep(xc - 0.35 * Ls, xc - 0.15 * Ls, u) * formK;
    return A * stossCurve(s);
  }
  const x = u - xc;
  // Review 1: a dune with room past its toe (ext > 0: linear dunes) lets the smaller layers
  // come back over 0.8 wl + 22 m past the toe (review 2; review 1 had 0.6 wl + 14, V1 0.6 wl + 10). Over 0.4 wl alone a small
  // seif's mask lifted ~8 m of transverse dunes beneath it within 4 m: a 1.8 slope at
  // (4763, 5647). Cell-filling dunes (ext 0) end their mask at the cell end, as before.
  if (x >= wl + ext) return 0;
  profileMask = 1 - (1 - smoothstep(0.6 * wl, wl + ext, x)) * strength;
  if (x >= wl) return 0;
  const t = slipBlend(A);
  profileW = (1 - smoothstep(0.75 * wl, wl, x)) * formK;
  // Zibar lee stretched to wl.
  const hz = A * stossCurve(1 - x / wl);
  if (t <= 0) return hz;
  // Slip lee in its own lengths, stretched to wl.
  const bo = BRINK_F * Ls;
  const hb = A * HB;
  const face = (hb - APRON_F * A) / REPOSE;
  const apron = (2 * APRON_F * A) / REPOSE;
  const wlS = bo + face + apron;
  const st = wlS / wl;
  const xs = x * st;
  let hs;
  if (xs < bo) hs = A * stossCurve(1 - xs / Ls);
  else if (xs < bo + face) {
    hs = hb - REPOSE * (xs - bo);
    profileLee = smoothstep(0.45, 0.55, t * REPOSE * st + (1 - t) * 0.2);
  } else {
    const q = Math.min(1, (xs - bo - face) / apron);
    hs = APRON_F * A * (1 - q) * (1 - q);
  }
  return hz + (hs - hz) * t;
}

/**
 * Revision 3 profile for a dune in a cell of length lambda whose crest the caller places:
 * V3 under 5 m, the V1 profile over 7 m, blended between (heights, masks, window, lee).
 * For cell-filling (transverse) dunes pass xc < 0 and the crest goes to lambda - wl.
 * maxLs caps the stoss length (linear dunes keep their flats).
 */
function duneProfileR3(u, xc, A, lambda, maxLs) {
  const tb = smoothstep(5, 7, A);
  let h3 = 0;
  let m3 = 1;
  let w3 = 0;
  let l3 = 0;
  if (tb < 1) {
    let Ls;
    let wl;
    let ext = 0;
    let c = xc;
    if (c < 0) {
      // Cell-filling: wl + Ls = lambda, with the brink offset tied to Ls.
      const t = slipBlend(A);
      wl = ((1 - t) * ZIBAR_K * A + t * (BRINK_F * lambda + SLIP_K * A)) / (1 + BRINK_F * t);
      Ls = lambda - wl;
      c = Ls;
    } else {
      Ls = Math.min(c, maxLs);
      wl = Math.min(leeLengthV3(A, Ls), lambda - c - 0.5);
      ext = Math.max(0, Math.min(0.8 * wl + 22, lambda - c - wl - 0.5));
    }
    h3 = duneProfileV3(u, c, A, Ls, wl, ext);
    m3 = profileMask;
    w3 = profileW;
    l3 = profileLee;
    if (tb <= 0) return h3;
  }
  const h1 = duneProfileV1(u, xc < 0 ? 0.78 * lambda : xc, A, lambda);
  if (tb >= 1) return h1;
  profileMask += (m3 - profileMask) * (1 - tb);
  profileW += (w3 - profileW) * (1 - tb);
  profileLee += (l3 - profileLee) * (1 - tb);
  profileA = A;
  return h3 + (h1 - h3) * tb;
}

// ---------------------------------------------------------------------------------------
// Dune layers

const LIN_S = 950;

/** Linear (seif) ridges running along the wind, slip face on the +across side. */
function linearDunes(a, c, amp) {
  const cw = c + 170 * N.simplex(a / 3100, c / 3100 + 7.7) + 38 * N.simplex(a / 620 + 3.1, c / 900);
  const k = cw / LIN_S;
  const cell = Math.floor(k);
  const u = (k - cell) * LIN_S;
  const hc = hash2(cell, 0, SEED_LIN);
  // Ridges fade in and out along their length, making terminations and junctions.
  const mod = smoothstep(-0.8, -0.15, N.simplex(a / 2300 + cell * 3.7, cell * 1.31));
  const A = Math.min(amp * (0.6 + 0.4 * hc) * mod, 0.095 * LIN_S);
  const xc = LIN_S * (0.55 + 0.1 * (hash2(cell, 1, SEED_LIN) - 0.5));
  return duneProfile(u, xc, A, LIN_S);
}

/** Linear ridges, revision 3: small ones (tapering ends) get the V3 round profile. */
function linearDunesV3(a, c, amp) {
  // D5 (review 2): a third, shorter meander (+-12 m over ~200 m) so a seif crest is not a ruled
  // line across the frame from the air.
  const cw = c + 170 * N.simplex(a / 3100, c / 3100 + 7.7) + 38 * N.simplex(a / 620 + 3.1, c / 900) + 12 * N.simplex(a / 210 + 9.3, c / 400 + 2.9);
  const k = cw / LIN_S;
  const cell = Math.floor(k);
  const u = (k - cell) * LIN_S;
  const hc = hash2(cell, 0, SEED_LIN);
  const mod = smoothstep(-0.8, -0.15, N.simplex(a / 2300 + cell * 3.7, cell * 1.31));
  const A = Math.min(amp * (0.6 + 0.4 * hc) * mod, 0.095 * LIN_S);
  const xc = LIN_S * (0.55 + 0.1 * (hash2(cell, 1, SEED_LIN) - 0.5));
  const h = duneProfileR3(u, xc, A, LIN_S, 14 * A);
  if (A < 7.5) return h;
  // D5 (review 2): summits and saddles every 300-500 m along a seif ridge instead of a wall
  // of constant height (a ruled line from the air). The ridge is scaled vertically (0.8-1.0):
  // its footprint and the masks that nest the smaller dunes stay put, so no slope steepens
  // (a scaled A moved the lee toe along the ridge and stacked small dunes onto it: test 9).
  const m = 0.9 + 0.1 * N.simplex(a / 420 + 5.1 * cell, 0.7 * cell);
  profileA *= m;
  return h * m;
}

/**
 * Transverse ridges, revision 3 (D1 + D2): cell-filling profiles, crest lines that end in
 * low noses where a neighbour takes over half a wavelength along (dislocations), vanish
 * where sand is short (interdune flats), bend broadly and irregularly, and run ahead where
 * low (crescent plan). Used for the small layers (55 m and 150 m).
 */
function transverseDunesV3(a, c, lambda, amp, sd) {
  const P = N2.simplex(c / (6 * lambda) + 1.7 * sd, a / (14 * lambda) - sd);
  const mc = 0.5 + 0.5 * N2.simplex(c / (3.3 * lambda) - sd, a / (3 * lambda));
  const aw =
    a +
    0.1 * lambda * N2.simplex(c / (2.4 * lambda) + sd, a / (5 * lambda)) +
    0.38 * lambda * N2.simplex(c / (9 * lambda) + sd, a / (20 * lambda)) +
    0.5 * lambda * smoothstep(-0.06, 0.06, P) -
    0.22 * lambda * (mc - 0.5);
  const k = aw / lambda;
  const cell = Math.floor(k);
  const u = (k - cell) * lambda;
  const m = 0.5 + 0.5 * N2.simplex(c / (3.3 * lambda) - sd, a / (3 * lambda) + cell * 0.71);
  let A = amp * (0.35 + 0.65 * m) * (0.75 + 0.25 * hash2(cell, sd | 0, SEED_TRANS));
  // Dislocations everywhere; interdune flats only in the 150 m layer (the 55 m layer then
  // dresses the floors between the bigger ridges, which is where real flats are rippled).
  A *= smoothstep(0.06, 0.32, Math.abs(P)) * (lambda > 84 ? smoothstep(0.18, 0.42, m) : 1);
  A = Math.min(A, lambda < 84 ? lambda / 14 : 0.105 * lambda);
  return duneProfileR3(u, -1, A, lambda, Infinity);
}

/** Big transverse layers, revision 3: the revision 2 crest lines, the R3 profile. */
function transverseDunesBigV3(a, c, lambda, amp, sd) {
  const aw = a + 0.3 * lambda * N2.simplex(c / (2.4 * lambda) + sd, a / (5 * lambda));
  const k = aw / lambda;
  const cell = Math.floor(k);
  const u = (k - cell) * lambda;
  const m = 0.5 + 0.5 * N2.simplex(c / (3.3 * lambda) - sd, a / (3 * lambda) + cell * 0.71);
  const A = Math.min(amp * (0.35 + 0.65 * m) * (0.75 + 0.25 * hash2(cell, sd | 0, SEED_TRANS)), 0.105 * lambda);
  return duneProfileR3(u, A >= 7 ? 0.78 * lambda : -1, A, lambda, Infinity);
}

/** Transverse ridges across the wind with wavy crests; slip face downwind. */
function transverseDunes(a, c, lambda, amp, sd) {
  const aw = a + 0.3 * lambda * N2.simplex(c / (2.4 * lambda) + sd, a / (5 * lambda));
  const k = aw / lambda;
  const cell = Math.floor(k);
  const u = (k - cell) * lambda;
  const m = 0.5 + 0.5 * N2.simplex(c / (3.3 * lambda) - sd, a / (3 * lambda) + cell * 0.71);
  const A = Math.min(amp * (0.35 + 0.65 * m) * (0.75 + 0.25 * hash2(cell, sd | 0, SEED_TRANS)), 0.105 * lambda);
  return duneProfile(u, 0.78 * lambda, A, lambda);
}

// Star dunes live on a jittered grid; each cell holds at most one, fully inside the cell.
const STAR_CELL = 1400;
/** @type {Map<number, Float64Array>} */
const starCache = new Map();

function starCell(ix, iz) {
  const key = (ix + 32768) * 65536 + (iz + 32768);
  let s = starCache.get(key);
  if (s) return s;
  s = new Float64Array(8);
  const cx = ix * STAR_CELL + 450 + (STAR_CELL - 900) * hash2(ix, iz, SEED_STAR);
  const cz = iz * STAR_CELL + 450 + (STAR_CELL - 900) * hash2(ix, iz, SEED_STAR + 1);
  regionWeights(cx, cz, W_STAR);
  let amp = 0;
  let prob = 0;
  for (let r = 0; r < REGION_COUNT; r++) {
    amp += W_STAR[r] * STAR_AMP[r];
    prob += W_STAR[r] * STAR_PROB[r];
  }
  // Keep the First Camp vista open.
  if (Math.hypot(cx, cz) < 800) prob = 0;
  const exists = hash2(ix, iz, SEED_STAR + 2) < prob && amp > 4;
  const A = amp * (0.7 + 0.3 * hash2(ix, iz, SEED_STAR + 3));
  s[0] = exists ? 1 : 0;
  s[1] = cx;
  s[2] = cz;
  s[3] = A;
  s[4] = Math.min(420, 5.2 * A);
  s[5] = 3 + Math.floor(hash2(ix, iz, SEED_STAR + 4) * 3);
  s[6] = hash2(ix, iz, SEED_STAR + 5) * Math.PI * 2;
  s[7] = (hash2(ix, iz, SEED_STAR + 6) - 0.5) * 1.6;
  starCache.set(key, s);
  return s;
}

/** Star dune height: a peak with 3-5 sharp curving arms. */
/** Amplitude of the star dune cell starDune() last looked at (0 if none). */
let lastStarAmp = 0;
/** Radial slope of the star dune at the last starDune() point (0 off the dune). */
let lastStarSlope = 0;

function starDune(x, z) {
  const s = starCell(Math.floor(x / STAR_CELL), Math.floor(z / STAR_CELL));
  lastStarAmp = s[0] === 0 ? 0 : s[3];
  lastStarSlope = 0;
  if (s[0] === 0) return 0;
  const dx = x - s[1];
  const dz = z - s[2];
  const R = s[4];
  const r2 = dx * dx + dz * dz;
  if (r2 >= R * R) return 0;
  const r = Math.sqrt(r2);
  const theta = Math.atan2(dz, dx) + (s[7] * r) / R;
  let arm = 1 - Math.abs(Math.sin(0.5 * s[5] * (theta - s[6])));
  arm *= arm;
  const reff = R * (0.4 + 0.6 * arm);
  const q = r / reff;
  if (q >= 1) return 0;
  lastStarSlope = (1.3 * s[3] * Math.pow(1 - q, 0.3)) / reff;
  return s[3] * Math.pow(1 - q, 1.3);
}

// ---------------------------------------------------------------------------------------
// Rock relief per region (metres relative to the floor; negative means buried)

const BUTTE_CELL = 460;

function kessamirRock(x, z) {
  const base = -4 + 22 * (N.ridged(x / 700, z / 700, 3) - 0.45);
  const cx = Math.floor(x / BUTTE_CELL);
  const cz = Math.floor(z / BUTTE_CELL);
  let best = -Infinity;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const ix = cx + i;
      const iz = cz + j;
      if (hash2(ix, iz, SEED_BUTTE) > 0.55) continue;
      const bx = (ix + 0.2 + 0.6 * hash2(ix, iz, SEED_BUTTE + 1)) * BUTTE_CELL;
      const bz = (iz + 0.2 + 0.6 * hash2(ix, iz, SEED_BUTTE + 2)) * BUTTE_CELL;
      const R = 45 + 110 * hash2(ix, iz, SEED_BUTTE + 3);
      const stretch = 1 + 0.9 * hash2(ix, iz, SEED_BUTTE + 6);
      const dx = x - bx;
      const dz = z - bz;
      const d2 = dx * dx + dz * dz;
      // The apron reaches dw < 1.69 R + 9 (warp up to 0.4 R), stretched along one axis.
      const reach = stretch * (1.69 * R + 9) + 5;
      if (d2 > reach * reach) continue;
      const H = 35 + 85 * hash2(ix, iz, SEED_BUTTE + 4);
      // Elongated, lobed outline: stretch along a random axis, then warp at two scales.
      const ang = hash2(ix, iz, SEED_BUTTE + 5) * Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const lu = (dx * ca + dz * sa) / stretch;
      const lv = -dx * sa + dz * ca;
      const dw = Math.sqrt(lu * lu + lv * lv) + 0.3 * R * N2.simplex(x / (R * 0.9) + ix * 1.7, z / (R * 0.9) + iz * 2.3) + 0.1 * R * N2.simplex(x / 40, z / 40);
      const t = (R - dw) / (0.16 * R + 5);
      const core = terrace(H * clamp01(t), 7.5, 0.35);
      const apronT = clamp01(1 + t / 1.8);
      const v = Math.max(core, 0.28 * H * apronT * apronT);
      if (v > best) best = v;
    }
  }
  return Math.max(base, best);
}

function ashenRock(x, z) {
  const m = N.fbm(x / 2100 + 50, z / 2100 - 20, 3);
  const e = 60 * smoothstep(-0.12, 0.08, m) + 90 * smoothstep(0.24, 0.44, m);
  return terrace(e, 15, 0.3) - 6;
}

const warpOut = { x: 0, y: 0 };

function narrowsRock(x, z) {
  const plateau = 42 + 8 * N.fbm(x / 900, z / 900, 2);
  N.warp(x, z, 1 / 1500, 300, warpOut);
  const n1 = Math.abs(N2.simplex(warpOut.x / 800, warpOut.y / 800));
  const n2 = Math.abs(N2.simplex(warpOut.x / 520 + 13.1, warpOut.y / 520 - 4.2));
  const cn = Math.min(n1, n2 * 1.15);
  // Slot canyons plus a few open sandy bays where canyons meet.
  const bay = smoothstep(0.1, 0.22, N2.fbm(x / 900 + 21.4, z / 900 - 8.8, 2));
  const canyon = Math.max(1 - smoothstep(0.11, 0.17, cn), bay);
  return terrace(plateau * (1 - canyon), 6, 0.3) - 7 * canyon;
}

function ribsRock(x, z) {
  return -10 + 14 * smoothstep(0.5, 0.85, N.fbm(x / 380, z / 380, 3));
}

function saltRock(x, z) {
  return -10 + 26 * smoothstep(0.62, 0.8, N2.fbm(x / 650 - 9, z / 650 + 4, 3));
}

/** Distance ratio from the Tharn Hollow centre (1 = rim). */
function tharnQ(x, z) {
  const dx = x - THARN_X;
  const dz = z - THARN_Z;
  const d = Math.sqrt(dx * dx + dz * dz) + 170 * N.simplex(x / 1100, z / 1100) + 55 * N.simplex(x / 330, z / 330);
  return d / THARN_RADIUS;
}

function tharnFloor(q) {
  const bowl = smoothstep(1.0, 0.45, q);
  return -terrace(THARN_DEPTH * bowl, 9, 0.35) - 5.5 * smoothstep(0.3, 0.1, q);
}

// Direction from the hollow towards First Camp: the wall band opens there so a Waker can
// ride down into the basin.
const THARN_GAP_ANG = Math.atan2(-THARN_Z, -THARN_X);

function tharnRock(q, x, z) {
  let wall = smoothstep(0.42, 0.55, q) * smoothstep(1.02, 0.9, q);
  if (wall > 0) wall *= 1 - smoothstep(0.9, 0.96, Math.cos(Math.atan2(z - THARN_Z, x - THARN_X) - THARN_GAP_ANG));
  return -6 + 7.2 * wall;
}

function regionRock(r, x, z, q) {
  switch (r) {
    case 1:
      return kessamirRock(x, z);
    case 2:
      return saltRock(x, z);
    case 3:
      return ribsRock(x, z);
    case 4:
      return ashenRock(x, z);
    case 5:
      return narrowsRock(x, z);
    case 6:
      return tharnRock(q, x, z);
    default:
      return -14;
  }
}

// ---------------------------------------------------------------------------------------
// First Camp shelf and beacon plinths (absolute rock surfaces, set up at module init)

const CAMP_TOP_RADIUS = 38;
const CAMP_DOME = 4.5; // the top falls this much to the rim, so the rim sits below the sight line
const CAMP_SLOPE = Math.tan((15 * Math.PI) / 180);
const CAMP_CLIFF = Math.tan((62 * Math.PI) / 180);
const CAMP_RAMP_ANGLE = -2.2; // towards the north-west
let campTop = 0;
let campReady = false;

const PLINTH_TOP_RADIUS = 16;
const PLINTH_MAX = 8;
const plinthX = new Float64Array(PLINTH_MAX);
const plinthZ = new Float64Array(PLINTH_MAX);
const plinthTop = new Float64Array(PLINTH_MAX);
let plinthCount = 0;

/**
 * First Camp: a low-domed sandstone promontory. Stepped strata cliffs on most sides; a
 * walkable terraced ramp (about 15 degrees, risers under 30) descends north-west into the erg.
 */
function campRock(x, z) {
  const d = Math.sqrt(x * x + z * z);
  if (d > 360) return -Infinity;
  const dw = Math.sqrt(x * x * 1.2 + z * z * 0.85) * (1 + 0.12 * N2.simplex(x / 260, z / 260)) + 4 * N2.simplex(x / 70, z / 70);
  const rr = Math.min(1, dw / CAMP_TOP_RADIUS);
  const top = campTop + 1.2 * N.simplex(x / 70, z / 70) - CAMP_DOME * rr * rr;
  if (dw <= CAMP_TOP_RADIUS) return top;
  const ang = Math.atan2(z, x);
  const ramp = smoothstep(0.55, 0.9, Math.cos(ang - CAMP_RAMP_ANGLE));
  const drop = (dw - CAMP_TOP_RADIUS) * (CAMP_CLIFF + (CAMP_SLOPE - CAMP_CLIFF) * ramp);
  // Risers on the ramp take almost the whole step, so its steepest parts stay walkable.
  return top - terrace(drop, 9 + (2.6 - 9) * ramp, 0.35 + 0.6 * ramp);
}

function plinthRock(x, z) {
  let best = -Infinity;
  for (let i = 0; i < plinthCount; i++) {
    const dx = x - plinthX[i];
    const dz = z - plinthZ[i];
    const d2 = dx * dx + dz * dz;
    if (d2 > 3600) continue;
    const d = Math.sqrt(d2);
    const v = plinthTop[i] - terrace(Math.max(0, d - PLINTH_TOP_RADIUS) * 0.4, 0.5, 0.9);
    if (v > best) best = v;
  }
  return best;
}

/** Dune attenuation near the camp and the plinths (sand apron, open vista). */
function duneAttenuation(x, z) {
  const dc = Math.sqrt(x * x + z * z);
  let att = smoothstep(140, 420, dc);
  for (let i = 0; i < plinthCount; i++) {
    const dx = x - plinthX[i];
    const dz = z - plinthZ[i];
    const d2 = dx * dx + dz * dz;
    if (d2 < 160 * 160) att = Math.min(att, smoothstep(40, 160, Math.sqrt(d2)));
  }
  return att;
}

// ---------------------------------------------------------------------------------------
// Sampling

/** Swells of corridors and pans, metres (only sampled where the relief is low). */
function undulation(a, c) {
  return 0.2 * N2.simplex(a / 120 + 17.3, c / 60 - 3.9) + 0.1 * N2.simplex(a / 50 - 8.1, c / 25 + 5.7);
}

/** Set by stackDunes(): D6 form (metres) and slip-face weight of the stacked layers. */
let stackForm = 0;
let stackLee = 0;

/**
 * The nested dune layers (sheet and star dunes excluded). Layers nest from large to small:
 * each smaller layer fades on the slip faces of the larger ones (profileMask), so stacked
 * slopes stay near the angle of repose:
 *   dune = lin + mLin * (t4 + m4 * (t2 + m2 * (t1 + m1 * t3)))
 * Form: the greatest over layers of amplitude x window x the masks above that layer.
 * @param {boolean} v3 revision 3 layers (else revision 2, or V1 while profileV2 is false)
 */
function stackDunes(a, c, lin, t4, t2, t1, t3, v3) {
  let form = 0;
  let lee = 0;
  let dLin = 0;
  let mLin = 1;
  if (lin > 0.5) {
    dLin = v3 ? linearDunesV3(a, c, lin) : linearDunes(a, c, lin);
    mLin = profileMask;
    form = profileA * profileW;
    lee = profileLee;
  }
  let d4 = 0;
  let m4 = 1;
  if (t4 > 0.05) {
    d4 = v3 ? transverseDunesBigV3(a, c, 560, t4, 53.1) : transverseDunes(a, c, 560, t4, 53.1);
    m4 = profileMask;
    form = Math.max(form, profileA * profileW * mLin);
    lee = Math.max(lee, profileLee * mLin);
  }
  let d2 = 0;
  let m2 = 1;
  if (t2 > 0.05) {
    d2 = v3 ? transverseDunesBigV3(a, c, 290, t2, 27.9) : transverseDunes(a, c, 290, t2, 27.9);
    m2 = profileMask;
    const k = mLin * m4;
    form = Math.max(form, profileA * profileW * k);
    lee = Math.max(lee, profileLee * k);
  }
  let d1 = 0;
  let m1 = 1;
  if (t1 > 0.05) {
    d1 = v3 ? transverseDunesV3(a, c, 150, t1, 11.3) : transverseDunes(a, c, 150, t1, 11.3);
    m1 = profileMask;
    const k = mLin * m4 * m2;
    form = Math.max(form, profileA * profileW * k);
    lee = Math.max(lee, profileLee * k);
  }
  let d3 = 0;
  if (t3 > 0.05) {
    d3 = v3 ? transverseDunesV3(a, c, 55, t3, 41.7) : transverseDunes(a, c, 55, t3, 41.7);
    const k = mLin * m4 * m2 * m1;
    form = Math.max(form, profileA * profileW * k);
    lee = Math.max(lee, profileLee * k);
  }
  stackForm = form;
  stackLee = lee;
  return dLin + mLin * (d4 + m4 * (d2 + m2 * (d1 + m1 * d3)));
}

/**
 * Full terrain sample at (x, z). Writes into and returns TERRAIN_SAMPLE (shared scratch).
 * @param {number} x
 * @param {number} z
 * @returns {typeof TERRAIN_SAMPLE}
 */
export function sampleTerrain(x, z) {
  const guard = profileV2 ? siteGuard(x, z) : 0;
  profileBudget = PROFILE_BUDGET * guard;
  const region = regionWeights(x, z, W);

  let floorBase = 0;
  let floorNoise = 0;
  let lin = 0;
  let t1 = 0;
  let t2 = 0;
  let t4 = 0;
  let t3 = 0;
  let sheet = 0;
  let lag = 0;
  let rr = 0;
  const tharnW = W[THARN_R];
  const q = tharnW > 0 ? tharnQ(x, z) : 2;
  for (let r = 0; r < REGION_COUNT; r++) {
    const w = W[r];
    if (w === 0) continue;
    floorBase += w * (r === THARN_R ? tharnFloor(q) : FLOOR_BASE[r]);
    floorNoise += w * FLOOR_NOISE[r];
    lin += w * LIN_AMP[r];
    t1 += w * T1_AMP[r];
    t2 += w * T2_AMP[r];
    t4 += w * T4_AMP[r];
    t3 += w * T3_AMP[r];
    sheet += w * SHEET_AMP[r];
    lag += w * LAG_BASE[r];
    rr += w * regionRock(r, x, z, q);
  }
  // The erg grows from modest dunes near camp to 90 m giants in its heart.
  const r0 = Math.sqrt(x * x + z * z);
  lin += W[0] * (34 + 56 * smoothstep(600, 3000, r0));

  const floor = floorBase + floorNoise * 9 * N.fbm(x / 2800, z / 2800, 3);

  const a = x * WX + z * WZ;
  const c = -x * WZ + z * WX;
  // Layers nest from large to small: each smaller layer fades on the slip faces of the
  // larger ones (profileMask), so stacked slopes stay near the angle of repose.
  //   dune = sheet + lin + mLin * (t4 + m4 * (t2 + m2 * (t1 + m1 * t3)))
  // Wind-stretched sand sheet: long along the wind, 80-250 m across it.
  const sh = sheet > 0.05 ? sheet * (0.5 + 0.5 * N2.simplex(a / 560 + 4.2, c / 160 - 1.9)) : 0;
  const star = starDune(x, z);
  const sAmp = lastStarAmp;
  // Star dune slip weight: the cone's own slope above 0.5 (D4 not built: the cone stays).
  const starLee = lastStarSlope > 0 ? smoothstep(0.45, 0.55, lastStarSlope) : 0;
  // Revision 3 everywhere the site guards allow it; revision 2 (V1 inside the guards) where
  // guard < 1, blended: h = mix(h_rev2, h_rev3, guard).
  let dune = 0;
  let form = 0;
  let lee = 0;
  let reliefRaw = 0;
  if (profileV3 && guard > 0) {
    dune = stackDunes(a, c, lin, t4, t2, t1, t3, true) + sh;
    form = stackForm;
    lee = stackLee;
    if (star > 0) {
      lee = star > dune ? Math.max(lee * smoothstep(0, 2, dune - star + 2), starLee) : lee;
      dune = smax(dune, star, Math.min(6, star));
      form = Math.max(form, Math.min(sAmp, 1.5 * star));
    }
    reliefRaw = dune - sh;
    const undK = (1 - smoothstep(0.4, 3, reliefRaw)) * (1 - W[SALT_R]);
    if (undK > 0) dune += undulation(a, c) * undK;
  }
  if (!profileV3 || guard < 1) {
    let d2v = stackDunes(a, c, lin, t4, t2, t1, t3, false) + sh;
    let f2 = stackForm;
    let l2 = stackLee;
    // Blend width shrinks with the star height so the outline has no step.
    if (star > 0) {
      l2 = star > d2v ? Math.max(l2 * smoothstep(0, 2, d2v - star + 2), starLee) : l2;
      d2v = smax(d2v, star, Math.min(6, star));
      f2 = Math.max(f2, Math.min(sAmp, 1.5 * star));
    }
    const r2 = d2v - sh;
    // T1b: corridors and pans are not dead flat: +-0.3 m swells stretched 2:1 along the wind,
    // only on low relief, never on the salt pan.
    const undK = profileV2 && guard > 0 ? (1 - smoothstep(0.4, 3, r2)) * (1 - W[SALT_R]) * guard : 0;
    if (undK > 0) d2v += undulation(a, c) * undK;
    if (!profileV3 || guard <= 0) {
      dune = d2v;
      form = f2;
      lee = l2;
      reliefRaw = r2;
    } else {
      dune = d2v + (dune - d2v) * guard;
      form = f2 + (form - f2) * guard;
      lee = l2 + (lee - l2) * guard;
      reliefRaw = r2 + (reliefRaw - r2) * guard;
    }
  }
  const att0 = duneAttenuation(x, z);
  dune *= att0;
  // Still water and a flat beach around the oasis.
  const attT = tharnW > 0 ? 1 - tharnW * smoothstep(0.38, 0.2, q) : 1;
  if (tharnW > 0) dune *= attT;
  const att = att0 * attT;

  const sandTop = floor + dune;
  let rock = floor + rr;
  if (campReady) rock = Math.max(rock, campRock(x, z));
  if (plinthCount > 0) rock = Math.max(rock, plinthRock(x, z));

  const S = TERRAIN_SAMPLE;
  S.h = smax(rock, sandTop, 1.2);
  S.sandTop = sandTop;
  S.rock = rock;
  S.floor = floor;
  S.dune = dune;
  S.salt = W[SALT_R] * (1 - smoothstep(0.4, 2.5, dune));
  S.red = W[RED_R];
  S.dark = W[DARK_R];
  S.tharn = tharnW;
  S.region = region;
  S.form = form * att;
  S.lee = lee * att;
  S.relief = reliefRaw > 0 ? reliefRaw * att : 0;
  S.pot = Math.max(0.8 * lin, t4, t2, t1, sAmp) * att;
  S.lag = lag;
  return S;
}

/**
 * Ground height at (x, z), metres. Deterministic, allocation-free.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function heightAt(x, z) {
  return sampleTerrain(x, z).h;
}

/**
 * Surface normal at (x, z) by central differences. Writes into `out` (e.g. a THREE.Vector3).
 * @template {{x: number, y: number, z: number}} T
 * @param {number} x
 * @param {number} z
 * @param {T} out
 * @returns {T}
 */
export function normalAt(x, z, out) {
  const e = 0.6;
  const hx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
  const hz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
  out.x = -hx * inv;
  out.y = inv;
  out.z = -hz * inv;
  return out;
}

/** True when bedrock is exposed at (x, z). */
function isRock(x, z) {
  const s = sampleTerrain(x, z);
  return s.rock >= s.sandTop;
}

/**
 * Surface type at (x, z).
 * @param {number} x
 * @param {number} z
 * @returns {'sand'|'rock'|'salt'|'water'}
 */
export function surfaceAt(x, z) {
  const s = sampleTerrain(x, z);
  if (s.rock >= s.sandTop) return 'rock';
  if (s.tharn > 0.3 && s.h < WATER_LEVEL) return 'water';
  if (s.salt > 0.5) return 'salt';
  return 'sand';
}

const RING_RADII = [4, 7, 11, 18, 28, 45, 72, 115, 185, 295, 470, ROCK_SEARCH_MAX];
const RING_DIRS = 16;

/**
 * Approximate distance to the nearest exposed rock, metres. 0 on rock; capped at
 * ROCK_SEARCH_MAX. Expanding ring search, then bisection along every hit direction of the
 * first ring that touches rock: 20-200 samples, so call it a few times per frame at most.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function rockDistance(x, z) {
  if (isRock(x, z)) return 0;
  let inner = 0;
  for (let ri = 0; ri < RING_RADII.length; ri++) {
    const r = RING_RADII[ri];
    const off = ri * 0.37;
    let best = Infinity;
    for (let k = 0; k < RING_DIRS; k++) {
      const ang = off + (k / RING_DIRS) * Math.PI * 2;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      if (!isRock(x + dx * r, z + dz * r)) continue;
      let lo = inner;
      let hi = r;
      for (let it = 0; it < 6; it++) {
        const mid = 0.5 * (lo + hi);
        if (isRock(x + dx * mid, z + dz * mid)) hi = mid;
        else lo = mid;
      }
      if (hi < best) best = hi;
    }
    if (best < Infinity) return best;
    inner = r;
  }
  return ROCK_SEARCH_MAX;
}

const REGION_OUT = { id: 'erg', name: 'The Vael Erg', index: 0, weights: new Float64Array(REGION_COUNT) };

/**
 * Region at (x, z). Returns a shared object (overwritten by the next call).
 * @param {number} x
 * @param {number} z
 * @returns {{ id: string, name: string, index: number, weights: Float64Array }}
 */
export function regionAt(x, z) {
  const i = regionWeights(x, z, REGION_OUT.weights);
  REGION_OUT.id = REGIONS[i].id;
  REGION_OUT.name = REGIONS[i].name;
  REGION_OUT.index = i;
  return REGION_OUT;
}

// ---------------------------------------------------------------------------------------
// Module init: First Camp and beacon sites

campTop = sampleTerrain(0, 0).floor + 48;
campReady = true;

/**
 * First Camp: a raised rock shelf at the origin overlooking the erg.
 * `y` is the spawn ground height; `yaw` faces north-north-west into the dune sea.
 */
export const FIRST_CAMP = Object.freeze({
  x: 0,
  z: 0,
  y: heightAt(0, 0),
  radius: CAMP_TOP_RADIUS,
  yaw: 0.35,
});

// `at` is [distance m, bearing degrees = atan2(z, x)] (docs/notes/v2-play.md 1.2): 3.0 to 3.7 km
// from the First Camp, about as near as each region begins (the camp's own region reaches 3.0
// to 3.4 km out). DEFAULT_DIST is only the fallback search, should a changed terrain spoil a spot.
const DEFAULT_DIST = [3600, 3700, 3800, 3500, 3900, 4000, 4200, 4400, 4600, 4800, 3400, 3200, 3000];
// Narrow Voice stands in the mouth of its canyon (`min`: the least weight of its own region, 0.85
// elsewhere): further in, the Waker (95 m turning radius) cannot turn round to leave
// (tools/ride-room.mjs).

/** The beacon the first ride goes to: open dunes all the way (Narrow Voice is a little nearer). */
export const FIRST_BEACON = 'ember-reed';

const BEACON_DEFS = [
  { id: 'low-hum', name: 'Low Hum', region: 'tharn', at: [3600, -62] },
  { id: 'quiet-tooth', name: 'Quiet Tooth', region: 'kessamir', at: [3600, -96] },
  { id: 'salt-bell', name: 'Salt Bell', region: 'saltglass', at: [3550, 170] },
  { id: 'rib-lantern', name: 'Rib Lantern', region: 'ribs', at: [3630, 137.5] },
  { id: 'ash-choir', name: 'Ash Choir', region: 'ashen', at: [3700, -21] },
  { id: 'narrow-voice', name: 'Narrow Voice', region: 'narrows', at: [3036, 101.98], min: 0.5 },
  { id: 'ember-reed', name: 'Ember Reed', region: 'emberfall', at: [3530, 49] },
];

const CANDIDATE_ANG = [0, 0.08, -0.08, 0.16, -0.16, 0.24, -0.24, 0.32, -0.32, 0.4, -0.4];

/** Flat, sand-covered and dry enough for a plinth that a player can walk up to. */
function goodPlinthSite(x, z, regionIndex, min = 0.85) {
  const r = regionWeights(x, z, W);
  if (r !== regionIndex || W[regionIndex] < min) return false;
  for (let k = 0; k < 9; k++) {
    const px = k === 0 ? x : x + 35 * Math.cos((k / 8) * Math.PI * 2);
    const pz = k === 0 ? z : z + 35 * Math.sin((k / 8) * Math.PI * 2);
    const s = sampleTerrain(px, pz);
    if (s.rock >= s.sandTop - 0.5) return false;
    if (s.h < WATER_LEVEL + 1) return false;
  }
  const n = normalAt(x, z, { x: 0, y: 0, z: 0 });
  return n.y > 0.94;
}

function chooseBeaconSites() {
  const rng = createRng(WORLD_SEED ^ 0xbeac0);
  const sites = [];
  for (const def of BEACON_DEFS) {
    const ri = REGION_INDEX[def.region];
    const c = REGION_CENTERS[ri];
    const base = Math.atan2(c.z, c.x) + rng.range(-0.06, 0.06);
    const [atDist, atDeg] = def.at;
    const ax = Math.round(Math.cos((atDeg * Math.PI) / 180) * atDist);
    const az = Math.round(Math.sin((atDeg * Math.PI) / 180) * atDist);
    let found = goodPlinthSite(ax, az, ri, def.min) ? { x: ax, z: az } : null;
    for (const dist of found ? [] : DEFAULT_DIST) {
      for (const da of CANDIDATE_ANG) {
        const x = Math.round(Math.cos(base + da) * dist);
        const z = Math.round(Math.sin(base + da) * dist);
        if (goodPlinthSite(x, z, ri)) {
          found = { x, z };
          break;
        }
      }
      if (found) break;
    }
    if (!found) throw new Error(`heightfield: no beacon site found for ${def.name}`);
    const top = sampleTerrain(found.x, found.z).sandTop + 6;
    sites.push(Object.freeze({ id: def.id, name: def.name, region: def.region, x: found.x, z: found.z, y: top, radius: PLINTH_TOP_RADIUS }));
  }
  return sites;
}

/**
 * The seven Beacon Spire sites, one per outer region, each on a raised rock plinth.
 * `y` is the plinth top height.
 * @type {ReadonlyArray<{id: string, name: string, region: string, x: number, z: number, y: number, radius: number}>}
 */
export const BEACON_SITES = Object.freeze(chooseBeaconSites());

for (const s of BEACON_SITES) {
  plinthX[plinthCount] = s.x;
  plinthZ[plinthCount] = s.z;
  plinthTop[plinthCount] = s.y;
  plinthCount++;
}

// Camp and beacon sites are frozen with the V1 profile; the world uses V2 from here on, and
// revision 3 outside the site guards (v2-terrain).
profileV2 = true;
profileV3 = true;

/**
 * Height with the V1 (pre look-terrain) dune profile. Tests only.
 * @param {number} x
 * @param {number} z
 */
export function heightAtV1(x, z) {
  profileV2 = false;
  profileV3 = false;
  const h = sampleTerrain(x, z).h;
  profileV2 = true;
  profileV3 = true;
  return h;
}

/**
 * Height with the revision 2 heightfield (look-terrain T1b, before v2-terrain). Tests only.
 * @param {number} x
 * @param {number} z
 */
export function heightAtV2(x, z) {
  profileV3 = false;
  const h = sampleTerrain(x, z).h;
  profileV3 = true;
  return h;
}

/**
 * Revision 3 dune cross-section for tests: a cell-filling transverse dune of height A in a
 * cell of length lambda (the crest sits at lambda - lee). Returns the height; profileLee and
 * profileMask are left as the profile set them.
 */
export function duneProfileV3Cell(u, A, lambda) {
  return duneProfileR3(u, -1, A, lambda, Infinity);
}

/** Direct profile calls for tests: [v2, v1]. */
export function duneProfilePair(u, xc, A, lambda) {
  profileBudget = Infinity;
  return [duneProfile(u, xc, A, lambda), duneProfileV1(u, xc, A, lambda)];
}
