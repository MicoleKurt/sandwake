/**
 * Beacon Spires (PLAN 3.5, spec WP2 section 5; look per docs/specs/beacon-realism.md). One
 * spire stands on each of the seven rock plinths that the heightfield stamps at
 * `BEACON_SITES`: a flagstone court with a kerb and a lee drift laid on the walkable ground, a
 * stepped pedestal of site-stone blocks, a 44-60 m shaft of coursed ashlar in five stages with
 * string courses, a continuous twist, door-high niches and a seam slot of glass pieces up each
 * face, a bronze lantern on top and a riveted bronze sounding hoop on cast arms. Geometry,
 * materials, beam and staging live in `world/beaconLook/`; each spire has its own identity
 * (beaconLook/sites.js).
 *
 * Unlit, the hoop hangs tilted and still, sand heaped on its low side, and the niche grilles
 * and the lowest metres of the seams breathe faintly at dusk and night. Standing beside the
 * pedestal on foot and holding E lights the wake plate, then the seam glass piece by piece
 * from the niche up, the one light climbing with it; sand trickles from the hoop. At full the
 * spire lights: the seams flood, the hoop levels and turns, the lantern catches and a beam of
 * light in dusty air rises from the throat. A shaft-glow card keeps a lit spire reading as lit
 * beyond 400 m where the seams are sub-pixel.
 *
 * Visuals are derived from `ctx.state.objectives.beacons` every frame: a beacon that turns
 * lit through `beacon:lit` plays the ignition; one that is already lit (save restore) is
 * shown lit at once. After `game:complete` the beams run the finale chorus.
 *
 * Events: emits `beacon:near`, `beacon:wake:progress`, `beacon:lit`, `ui:prompt`,
 * `ui:prompt:clear`; listens to `beacon:lit`, `game:complete`, `game:start`, `quality:change`.
 * @module world/beacons
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hashString, mulberry32 } from '../core/rng.js';
import { BEACON_SITES } from './heightfield.js';
import { sandColorAt } from './rockMaterial.js';
import { STANDARD_LOOK, lookFor, shaftHeight } from './beaconLook/sites.js';
import { planShaft, buildShaftGeometry, planApothem } from './beaconLook/shaft.js';
import { buildStepsGeometry, buildCourtGeometry, planFallen, buildFallenGeometry, buildMoundGeometry, TIERS, PAVE_LIFT } from './beaconLook/court.js';
import { createCourtSand, buildSandGeometry, SAND_R, WIND } from './beaconLook/courtSand.js';
import { buildHoopGeometry, createBronzeMaterial, HOOP_COLLAR_LOW, HOOP_COLLAR_HIGH } from './beaconLook/bronze.js';
import { createStoneMaterial, createGlassMaterial, atmoRefs, tierOf, getBeaconNoise } from './beaconLook/stoneMaterial.js';
import { ensureMasonry, masonSize, pumpMasonry } from './structures/masonTex.js';
import { groundLook, readGroundLook } from './structures/propSand.js';
import { safeNormals } from './beaconLook/emit.js';
import { buildBeamGeometry, createBeamMaterial, buildLanternGlowGeometry, createLanternGlowMaterial } from './beaconLook/beam.js';
import { wakeFillY, lightPlacement, settleFlicker, lanternLevel, plateLevel, LIGHT_SETTLED_Y } from './beaconLook/staging.js';
import { buildFanGeometry, createFanMaterial, buildCallerShadowGeometry, createCallerShadowMaterial, shadowStrength } from './beaconLook/courtShadow.js';
import { buildNearColumnGeometry, createNearColumnMaterial, buildMoteGeometry, createMoteMaterial, NEAR_FADE } from './beaconLook/beamNear.js';
import { buildFarGeometry, createFarMaterial, FAR_START, FAR_FADE } from './beaconLook/farSpire.js';

// ---------------------------------------------------------------------------------------
// Constants

/** Beacon ids in pitch order, lowest note first (the finale chorus plays in this order). */
export const BEACON_ORDER = ['low-hum', 'quiet-tooth', 'salt-bell', 'rib-lantern', 'ash-choir', 'narrow-voice', 'ember-reed'];
/** Total number of spires. */
export const BEACON_TOTAL = 7;

/**
 * Spire sites (spec 5.1). The heightfield already stamps a plinth at each of these, so this
 * is the same frozen list.
 * @returns {ReadonlyArray<{id: string, name: string, region: string, x: number, y: number, z: number, radius: number}>}
 */
export function computeBeaconSites() {
  return BEACON_SITES;
}

/** Standard spire dimensions, metres (spec beacon-realism 2.2; each site varies them, sites.js). */
export const SPIRE = Object.freeze({
  pedestalTop: 1.6,
  height: 46,
  capHeight: 6.5,
  ringY: 32,
  ringRadius: 7.4,
  ringTube: 1.1,
  baseSide: 6.4,
  topSide: 3.0,
  twist: (60 * Math.PI) / 180,
  beamLength: 3000,
});

/** Pedestal tier sides (bottom to top), metres. */
const PED_SIDES = [9.6, 8.4, 7.2];

/** Interaction tuning (spec 5.4). */
export const WAKE = Object.freeze({
  radius: 4.5,
  /** Also in reach within this distance of the pedestal's footprint. */
  pedestalReach: 1.6,
  holdTime: 2.5,
  decay: 1.5,
  nearIn: 60,
  nearOut: 80,
});

const RING_TILT = (12 * Math.PI) / 180;
/** The hoop hangs on a collar this far below its plane. */
const RING_DROP = -HOOP_COLLAR_LOW;
const RING_SPEED = 0.15;
const LIGHT_RANGE = 180;
/**
 * Point-light intensity (candela) when settled at night (tuned by capture). With the light
 * 6.5 m up the axis this gives a pool brightest at the foot of the steps and about 2.5x
 * dimmer at the kerb; the far side of the mound stays moonlit.
 */
const LIGHT_I = 44;
/** Beacon light colour: the spec teal, so the lit court lands at hue 150-175. */
const LIGHT_COL = '#40D8CC';
const X_AXIS = new THREE.Vector3(1, 0, 0);
/** Shared time uniform for every spire material. */
const timeUniform = { value: 0 };
/** Pedestal and pavement are built lazily within this distance of the camera. */
const BUILD_DISTANCE = 4500;
const PROMPT = { id: 'beacon', key: 'E', text: 'Hold — wake the spire' };
const drawSize = new THREE.Vector2();

// ---------------------------------------------------------------------------------------
// Pure logic (tested in tests/beacons-*.test.js)

/**
 * Wake progress after `dt`: fills over 2.5 s while held, drains at 1.5x that rate when
 * released (floor 0, ceiling 1).
 * @param {number} p current progress 0..1
 * @param {boolean} holding
 * @param {number} dt seconds
 * @returns {number}
 */
export function stepWakeProgress(p, holding, dt) {
  if (holding) return Math.min(1, p + dt / WAKE.holdTime);
  return Math.max(0, p - (dt * WAKE.decay) / WAKE.holdTime);
}

/**
 * Near-state hysteresis: becomes near inside 60 m, stops being near beyond 80 m.
 * @param {boolean} wasNear
 * @param {number} dist metres to the spire
 * @returns {boolean}
 */
export function nextNear(wasNear, dist) {
  return wasNear ? dist <= WAKE.nearOut : dist < WAKE.nearIn;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => v * v * (3 - 2 * v);
const smoothstep = (a, b, v) => smooth(clamp01((v - a) / (b - a)));

/**
 * Ignition timeline at `age` seconds after the spire was lit (spec 5.4).
 * seam: flood 0..1 over 0-1.2 s; ring: level and spin-up 0..1 over 0.4-1.6 s;
 * grow: beam height 0..1 (ease-out) over 1.2-2.7 s; pulse: 2.5 decaying to 1 over 1.2-2.7 s.
 * @param {number} age seconds (Infinity = settled)
 * @param {{seam: number, ring: number, grow: number, pulse: number}} out
 * @returns {{seam: number, ring: number, grow: number, pulse: number}}
 */
export function ignition(age, out) {
  out.seam = clamp01(age / 1.2);
  out.ring = smooth(clamp01((age - 0.4) / 1.2));
  const g = clamp01((age - 1.2) / 1.5);
  out.grow = 1 - (1 - g) * (1 - g) * (1 - g);
  out.pulse = 1 + 1.5 * (1 - g) * (1 - g);
  return out;
}

/**
 * Finale modulation of one beam `s` seconds after `game:complete` (spec 8.2, times shifted
 * so 0 = game:complete). `s < 0` means no finale; `Infinity` means long settled (restore).
 * @param {number} s seconds since game:complete
 * @param {number} order 0..6 position in pitch order
 * @param {{pulse: number, width: number, band: number, ring: number}} out
 *   pulse multiplier, width multiplier, band position 0..1 (or -1 for none), ring speed x
 * @returns {{pulse: number, width: number, band: number, ring: number}}
 */
export function finaleBeam(s, order, out) {
  out.pulse = 1;
  out.width = 1;
  out.band = -1;
  out.ring = 1;
  if (s < 0) return out;
  const chorus = order * 0.6;
  if (s >= chorus && s < chorus + 1.2) out.pulse = 2.2;
  if (s >= 4.5) {
    // Swell for 20 s, then settle over 3 s to the permanent finale look.
    const settle = smooth(clamp01((s - 24.5) / 3));
    out.width = 2.5 + (1.5 - 2.5) * settle;
    out.pulse = 1.8 + (1.2 - 1.8) * settle;
    if (s < 24.5) out.ring = 3;
    if (s < 34.5) {
      const ph = (s - 4.5) % 6;
      if (ph < 3) out.band = ph / 3;
    }
  }
  return out;
}

/**
 * Beam half-width core in metres at `dist`, never thinner than 2 px (4 px wide).
 * Mirrors the vertex shader.
 * @param {number} dist metres from the camera
 * @param {number} tanHalfFov tan of half the vertical field of view
 * @param {number} viewportH viewport height in pixels
 * @param {number} v 0 at the beam base, 1 at its top
 * @param {number} [widthMul]
 * @returns {number}
 */
export function beamHalfWidth(dist, tanHalfFov, viewportH, v, widthMul = 1) {
  const px = (dist * 2 * tanHalfFov) / viewportH;
  return Math.max((1 + 6 * Math.sqrt(v)) * widthMul, 2 * px);
}

/**
 * Storm dimming applied to the beams: full storm normally, eased to nothing over 3 s once
 * the finale has started (the chorus must be visible even if a storm is raging).
 * @param {number} storm 0..1 from the weather
 * @param {number} sinceComplete seconds since the seventh lighting (negative: no finale)
 * @returns {number}
 */
export function beamStorm(storm, sinceComplete) {
  if (sinceComplete < 0) return storm;
  return storm * (1 - smooth(clamp01(sinceComplete / 3)));
}

/**
 * Signed distance from (x, z) to an equilateral triangle centred on the origin with one
 * corner at +z, circumradius `R` (negative inside).
 * @param {number} x
 * @param {number} z
 * @param {number} R
 * @returns {number}
 */
export function triangleSdf(x, z, R) {
  const k = Math.sqrt(3);
  const r = (R * k) / 2; // half side
  let px = Math.abs(x) - r;
  let py = z + r / k;
  if (px + k * py > 0) {
    const nx = (px - k * py) / 2;
    const ny = (-k * px - py) / 2;
    px = nx;
    py = ny;
  }
  px -= Math.min(Math.max(px, -2 * r), 0);
  return -Math.hypot(px, py) * Math.sign(py);
}


/** Circumradius of an equilateral triangle with side `s`. */
const circum = (s) => s / Math.sqrt(3);

// ---------------------------------------------------------------------------------------
// Geometry (spec beacon-realism B3-B6: built in beaconLook/; these exports delegate)

/** Shaft parameters for a site look (or the standard spire). */
function shaftParams(look, seed) {
  return {
    H: shaftHeight(look), sideFoot: look.sideFoot, sideTop: look.sideTop, twist: look.twist,
    lantern: look.lantern, throat: look.throat, finial: look.finial, missing: look.missing, shear: look.shear ?? 0, seed,
  };
}

/**
 * The standard shaft as one geometry (stone and seam glass merged, identity index): masonry
 * stages, string courses, niches, seam slot and lantern. Attributes: position, normal, aFace
 * (x = 1 on the seam glass), aExtra, aBlk.
 * @param {number} [seed]
 * @returns {THREE.BufferGeometry}
 */
export function buildMonolithGeometry(seed = 0x5a17c) {
  const plan = planShaft(shaftParams(STANDARD_LOOK, seed));
  const g = buildShaftGeometry(plan, { lod: 'near', plates: false });
  const merged = /** @type {THREE.BufferGeometry} */ (mergeGeometries([g.stone, g.glass]));
  g.stone.dispose();
  g.glass.dispose();
  g.bronze.dispose();
  const n = merged.getAttribute('position').count;
  const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  merged.setIndex(new THREE.BufferAttribute(idx, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * The stepped pedestal: three tiers of separate site-stone blocks. Local origin at the plinth
 * surface, corner at +z (the collider's plan).
 * @param {number} seed
 * @returns {THREE.BufferGeometry}
 */
export function buildPedestalGeometry(seed) {
  return buildStepsGeometry(seed);
}

/**
 * The court around the pedestal: threshold, paving and kerb on the given ground, and the sand
 * over it. Heights follow `heightAt` (world space minus `origin`); world-aligned.
 * @param {(x: number, z: number) => number} heightAt walkable ground height
 * @param {THREE.Vector3} origin spire base in world space
 * @param {number} seed
 * @param {number} [yaw]
 * @param {'slabs'|'sand'} [part]
 * @returns {THREE.BufferGeometry}
 */
export function buildPavementGeometry(heightAt, origin, seed, yaw = 0, part = 'slabs') {
  const sand = createCourtSand({ ground: heightAt, base: origin, yaw, seed });
  return part === 'sand' ? buildSandGeometry(sand) : buildCourtGeometry({ sand, seed });
}

/**
 * The standard sounding hoop with its collars, arms and stays. Origin at the lower collar on
 * the axis (the tilt pivots there); hoop plane RING_DROP above it.
 * @returns {THREE.BufferGeometry}
 */
export function buildRingGeometry() {
  const plan = planShaft(shaftParams(STANDARD_LOOK, 1));
  return buildHoopGeometry({ R: SPIRE.ringRadius, band: STANDARD_LOOK.hoopBand, collarR: hoopCollars(plan, SPIRE.ringY), seed: 1 }).geometry;
}

/** Collar radii (lower, upper) for a hoop centred at `hoopY` on a planned shaft. */
function hoopCollars(plan, hoopY) {
  const yl = hoopY + HOOP_COLLAR_LOW;
  const yh = Math.min(plan.H - 1, hoopY + HOOP_COLLAR_HIGH);
  return [planApothem(plan, yl) * 2 + 0.28, planApothem(plan, yh) * 2 + 0.24];
}


// ---------------------------------------------------------------------------------------
// Shaft glow card

// Shaft glow: a camera-facing card in front of the monolith that keeps a lit (or waking)
// spire reading as lit when its seams are sub-pixel. Fades in between 400 and 900 m; close
// up the real seams carry it.
const GLOW_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iP;   // seam intensity, fill 0..1, height, -
uniform float uTanHalfFov;
uniform float uViewportH;
uniform float uR0;
uniform float uR1;
varying float vLat;
varying float vHalfW;
varying float vCore;
varying float vV;
varying float vDist;
varying vec4 vP;
void main() {
	vec3 toCam = cameraPosition - iBase;
	toCam.y = 0.0;
	float dist = max( length( toCam ), 1.0 );
	vec3 dir = toCam / dist;
	vec3 right = vec3( dir.z, 0.0, - dir.x );
	float v = position.y;
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float R = mix( uR0, uR1, v );
	float halfW = max( R * 0.9, 7.0 * px );
	vLat = position.x * halfW;
	vHalfW = halfW;
	vCore = max( 0.16, 0.9 * px );
	vec3 wp = iBase + vec3( 0.0, v * iP.z, 0.0 ) + dir * ( R + 0.4 ) + right * vLat;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	vV = v;
	vDist = dist;
	vP = iP;
}
`;

const GLOW_FRAG = /* glsl */ `
uniform float uStorm;
varying float vLat;
varying float vHalfW;
varying float vCore;
varying float vV;
varying float vDist;
varying vec4 vP;
void main() {
	if ( vP.x <= 0.0 ) discard;
	float a = abs( vLat );
	float core = exp( - pow( a / vCore, 2.0 ) );
	float halo = exp( - 3.0 * a / vHalfW ) * 0.3 * ( 1.0 - smoothstep( 0.6, 1.0, a / vHalfW ) );
	float filled = 1.0 - smoothstep( vP.y - 0.01, vP.y + 0.01, vV );
	float far = smoothstep( 400.0, 900.0, vDist ) * mix( 1.0, 0.45, smoothstep( 2000.0, 7000.0, vDist ) );
	vec3 c1 = vec3( 0.0319, 0.745, 0.527 );
	vec3 c2 = vec3( 0.686, 1.0, 0.904 );
	vec3 col = ( mix( c1, c2, core * 0.7 ) * core * 2.2 + c1 * halo ) * vP.x * filled * far * ( 1.0 - 0.7 * uStorm );
	gl_FragColor = vec4( col, 1.0 );
}
`;

function buildGlowGeometry() {
  const pos = [];
  const idx = [];
  const rows = 12;
  for (let j = 0; j <= rows; j++) {
    pos.push(-1, j / rows, 0, 1, j / rows, 0);
    if (j < rows) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

// ---------------------------------------------------------------------------------------
// System

/** Sand tone per region id for the dust on the stone. */
const REGION_SAND = {
  tharn: '#B99A68',
  kessamir: '#B79A78',
  saltglass: '#E4DED0',
  ribs: '#CDB083',
  ashen: '#A99477',
  narrows: '#C98F5C',
  emberfall: '#B8734A',
  erg: '#C2A075',
};

/** Linear sand colour at a world point: the terrain's own (rockMaterial), else REGION_SAND. */
function siteSand(x, z, region) {
  try {
    const out = [0, 0, 0];
    sandColorAt(x, z, out);
    if (out.every((v) => Number.isFinite(v)) && out[0] + out[1] + out[2] > 0.05) return new THREE.Color(out[0], out[1], out[2]);
  } catch {
    /* fall back below (spec I-5) */
  }
  return new THREE.Color(REGION_SAND[region] ?? REGION_SAND.erg);
}

/** Display luminance (linear, Rec. 709). */
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * Site stone from the look's own hue, set against the sand it stands on: a third darker than
 * the terrain's sand and a fifth less saturated, so the steps can never melt into the ground.
 * @param {string} hex @param {THREE.Color} sand
 */
function siteStoneColor(hex, sand) {
  const c = new THREE.Color(hex);
  const l = lum(c);
  c.r = l + (c.r - l) * 0.78;
  c.g = l + (c.g - l) * 0.78;
  c.b = l + (c.b - l) * 0.78;
  // The terrain draws about 0.65 of the sand albedo; the darkest looks keep part of their own value.
  const want = 0.65 * 0.66 * lum(sand);
  return c.multiplyScalar((want * 0.75 + l * 0.62 * 0.25) / Math.max(1e-3, l));
}

/** Near-LOD switch distance (m): Low and Medium switch to the mid LOD at 200 m, others 300 m. */
const NEAR_LOD = [200, 200, 300];
/** Metres over which the near and mid stone dither into each other (spec T7). */
const LOD_BAND = 40;
/**
 * Build steps per spire (spec T14: each a few ms): the five shaft stages, the shaft merge, the
 * steps, paving with kerb and fallen blocks, the sand bed, the mound, then one merge of all the
 * site stone into one draw with its light-shadow fans. The sand is a draw of its own.
 */
const BUILD_STEPS = 11;

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createBeaconSystem(ctx) {
  const { scene, camera, world, events, state } = ctx;
  ensureMasonry(ctx.renderer, masonSize(ctx.quality?.preset ?? ctx.quality?.name));
  const tierNow = () => tierOf(ctx.quality?.name ?? ctx.quality?.preset ?? 'medium');
  let tier = tierNow();
  const tierFn = () => tier;
  const atmo = atmoRefs(ctx);
  const nightU = { value: 0 };
  const scatter = /** @type {any} */ (ctx.systems?.scatter);
  /** Ground the player stands on, exact wherever the camera is (rock pavement included). */
  // The ground without the court sand (the court is built on it).
  const bareGround = scatter?.groundAt ?? null;
  const heightBefore = world.heightAt;
  // Never world.heightAt here: beyond 40 m from the camera that is the mean pavement surface,
  // 0.2 m over a mound that has no pavement, and a court built from afar stood that much too high.
  const groundAt = bareGround ?? ((x, z) => heightBefore(x, z));
  const makeSand = ctx.systems?.world?.terrain?.look?.createSandPropMaterial;
  const sampleLook = ctx.systems?.world?.terrain?.look?.sampleLook;
  const farShadow = /** @type {any} */ (world).farShadow;

  /**
   * @typedef {Object} Spire
   * @property {string} id
   * @property {number} order        pitch order index
   * @property {THREE.Group} group
   * @property {THREE.Group} body     shaft, lantern and hoop (leans for Quiet Tooth)
   * @property {THREE.Group} ringTilt
   * @property {THREE.Vector3} base   plinth surface at the centre (world)
   * @property {number} yaw
   * @property {number} seed
   * @property {any} look
   * @property {any} plan
   * @property {number} H             shaft height
   * @property {number} hoopY         hoop centre above the pedestal top
   * @property {any} stone            shaft stone material
   * @property {any} fallenMat        shaft stone for the fallen blocks (takes the beacon light)
   * @property {any} site             site stone material
   * @property {any} glass
   * @property {any} bronze
   * @property {THREE.Object3D[]} nearM near-LOD meshes
   * @property {THREE.Object3D[]} midM  mid-LOD meshes
   * @property {number} built         build steps done (BUILD_STEPS = all)
   * @property {any[]} fallen
   * @property {THREE.BufferGeometry[]} owned geometries to dispose
   * @property {any[]} mats           materials to dispose
   * @property {number} ign           seconds since ignition (-1 not lit, Infinity settled)
   * @property {number} ignPin        debug: ignition clock held at this value (-1 off)
   * @property {boolean} pending      a beacon:lit event asked for an ignition
   * @property {number} spin          ring spin angle
   * @property {number} progress      wake progress 0..1
   * @property {number} pin           debug: progress held at this value (-1 off)
   * @property {number} fill0         seam fill when ignition started
   * @property {boolean} near
   * @property {boolean} dusted       ignition dust ring emitted
   * @property {boolean} curtain      ignition sand curtain emitted
   * @property {number} sandT         sand stream emission accumulator
   * @property {THREE.Vector3} top    lantern mouth (world)
   */
  /** @type {Spire[]} */
  const spires = [];
  for (const id of BEACON_ORDER) {
    const b = state.objectives.beacons.find((e) => e.id === id);
    if (!b) continue;
    const seed = hashString(id);
    const regionId = world.regionAt(b.x, b.z).id;
    const sand = siteSand(b.x, b.z, regionId);
    const base = new THREE.Vector3(b.x, groundAt(b.x, b.z), b.z);
    const yaw = mulberry32(seed)() * Math.PI * 2;
    const look = lookFor(id);
    const plan = planShaft(shaftParams(look, seed));
    const H = plan.H;
    const hoopY = look.hoopFrac * H;
    const group = new THREE.Group();
    group.name = `spire-${id}`;
    group.position.copy(base);
    group.rotation.y = yaw;
    const body = new THREE.Group();
    body.position.y = SPIRE.pedestalTop;
    body.rotation.x = look.lean;
    group.add(body);

    const race = new THREE.Vector3(hoopY + HOOP_COLLAR_LOW - 0.5, hoopY - look.hoopBand / 2, Math.min(H - 1, hoopY + HOOP_COLLAR_HIGH) - 0.3);
    const stone = createStoneMaterial({ mode: 'shaft', tier: tierFn, time: timeUniform, atmo, sand, tint: look.stoneTint, varnish: look.varnish, salt: look.salt, race, H });
    // The mid LOD's stone shares every uniform but its own dither fade (LOD cross-fade).
    const stoneMid = createStoneMaterial({ mode: 'shaft', tier: tierFn, time: timeUniform, atmo, sand, share: stone });
    const fallenMat = createStoneMaterial({ mode: 'shaft', pointLit: true, tier: tierFn, time: timeUniform, atmo, sand, tint: look.stoneTint, varnish: look.varnish, salt: look.salt, race, H });
    const site = createStoneMaterial({ mode: 'site', tier: tierFn, time: timeUniform, atmo, sand, site: siteStoneColor(look.siteStone, sand), salt: look.salt });
    // The terrain's own sand, taking the look of the open ground beside the mound.
    const sandMat = makeSand ? makeSand({ x: b.x + 70, z: b.z + 40 }) : new THREE.MeshStandardMaterial({ color: sand.clone().multiplyScalar(0.65), roughness: 0.93 });
    const glass = createGlassMaterial({ time: timeUniform, atmo, tier: tierFn });
    const bronze = createBronzeMaterial({ atmo, sand, tier: tierFn });
    if (farShadow) for (const m of [stone, stoneMid, fallenMat, site]) farShadow.install(m, { ground: base.y });

    // Mid LOD (built now for every spire): plain stages, string courses, seam strips, lantern.
    const mid = buildShaftGeometry(plan, { lod: 'mid', yaw });
    const midStone = new THREE.Mesh(mid.stone, stoneMid);
    const midGlass = new THREE.Mesh(mid.glass, glass);
    const midBronze = new THREE.Mesh(mid.bronze, bronze);
    for (const m of [midStone, midBronze]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    body.add(midStone, midGlass, midBronze);

    const ringTilt = new THREE.Group();
    ringTilt.position.y = hoopY - RING_DROP;
    const hoop = buildHoopGeometry({ R: look.hoopR, band: look.hoopBand, collarR: hoopCollars(plan, hoopY), tubes: look.tubes, flare: look.flare ?? 0, seed });
    const ring = new THREE.Mesh(hoop.geometry, bronze);
    ring.castShadow = true;
    ring.receiveShadow = true;
    ringTilt.add(ring);
    body.add(ringTilt);
    scene.add(group);

    // Lantern mouth (beam base) in world space, lean included.
    group.updateMatrixWorld(true);
    const top = body.localToWorld(new THREE.Vector3(0, H + 0.5 + Math.min(3.6, look.lantern * 0.62), 0));

    spires.push({
      id, order: BEACON_ORDER.indexOf(id), group, body, ringTilt, base, yaw, seed, look, plan, H, hoopY,
      stone, stoneMid, fallenMat, site, sandMat, sandField: null, glass, bronze, nearM: [], midM: [midStone, midGlass, midBronze], built: 0, fallen: [],
      owned: [mid.stone, mid.glass, mid.bronze, hoop.geometry], mats: [stone, stoneMid, fallenMat, site, glass, bronze, sandMat],
      parts: { stone: [], glass: [], bronze: [], site: [], casters: [] }, fanMat: null, nearStoneM: null, midStoneM: midStone,
      ign: -1, ignPin: -1, pin: -1, pending: false, spin: (seed % 628) / 100, progress: 0, fill0: 0,
      near: false, dusted: false, curtain: false, sandT: 0, top,
    });
  }

  /** Add a mesh to a spire and remember its geometry. */
  function addMesh(s, parent, geo, mat, shadows, list) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = shadows;
    m.receiveShadow = true;
    parent.add(m);
    s.owned.push(geo);
    if (list) list.push(m);
    return m;
  }

  /** Merge geometries and free the pieces. */
  function mergeParts(list) {
    const g = /** @type {THREE.BufferGeometry} */ (list.length === 1 ? list[0] : mergeGeometries(list));
    if (list.length > 1) for (const p of list) p.dispose();
    list.length = 0;
    safeNormals(g);
    g.computeBoundingSphere();
    return g;
  }

  /** Build one more piece of the nearest unbuilt spire (keeps each frame's work small). */
  function buildStep(s) {
    const P = s.parts;
    const toWA = new THREE.Matrix4().makeRotationY(s.yaw);
    if (s.built < 5) {
      // One shaft stage per frame.
      const g = buildShaftGeometry(s.plan, { lod: 'near', yaw: s.yaw, stage: s.built });
      P.stone.push(g.stone);
      P.glass.push(g.glass);
      P.bronze.push(g.bronze);
    } else if (s.built === 5) {
      const st = addMesh(s, s.body, mergeParts(P.stone), s.stone, true, s.nearM);
      s.nearStoneM = st;
      addMesh(s, s.body, mergeParts(P.glass), s.glass, false, s.nearM);
      addMesh(s, s.body, mergeParts(P.bronze), s.bronze, true, s.nearM);
      for (const m of s.nearM) m.visible = false;
    } else if (s.built === 6) {
      // The sand round the spire is one field; the steps, turned into the world-aligned court
      // frame so all site stone merges, read it for the line where they go under.
      s.fallen = planFallen({ ground: groundAt, base: s.base, yaw: s.yaw, seed: s.seed, count: s.look.fallen, dims: s.plan.missing });
      const mounds = s.fallen.map((f) => ({ x: f.x, z: f.z, h: Math.min(0.5, f.h * 0.45) }));
      s.sandField = createCourtSand({ ground: groundAt, base: s.base, yaw: s.yaw, seed: s.seed, both: s.look.bothDrift, fallen: mounds, toward: { x: 0, z: 0 } });
      const F = s.sandField;
      const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
      const turn = (x, z) => [x * cy - z * sy, x * sy + z * cy];
      P.site.push(buildStepsGeometry(s.seed, { sandAt: (x, z) => F.top(x * cy + z * sy, -x * sy + z * cy), path: turn(F.pathX, F.pathZ), wind: turn(WIND.x, WIND.z) }).applyMatrix4(toWA));
    } else if (s.built === 7) {
      P.site.push(buildCourtGeometry({ sand: s.sandField, seed: s.seed, casters: P.casters }));
      const fg = buildFallenGeometry(s.fallen, { sand: s.sandField, seed: s.seed });
      const fm = addMesh(s, s.group, fg, s.fallenMat, true, null);
      fm.rotation.y = -s.yaw;
      for (const f of s.fallen) P.casters.push({ x: f.x, z: f.z, h: f.h * (1 - f.bury) + 0.1, len: Math.max(f.len, f.depth), depth: Math.min(f.len, f.depth) });
    } else if (s.built === 8) {
      const sg = buildSandGeometry(s.sandField);
      if (s.sandMat.userData.placeAt && sampleLook) {
        const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
        const look = groundLook(sg, 0, 0, (u, v, out) => sampleLook(s.base.x + u * cy - v * sy, s.base.z + u * sy + v * cy, out));
        while (!look.next().done);
        readGroundLook(s.sandMat);
      }
      const sm = addMesh(s, s.group, sg, s.sandMat, false, null);
      sm.name = 'spire-sand';
      sm.rotation.y = -s.yaw;
    } else if (s.built === 9) {
      P.site.push(buildMoundGeometry({ sand: s.sandField, base: s.base, seed: s.seed, toward: { x: 0, z: 0 } }));
    } else if (s.built === 10) {
      // All site stone and sand in one draw (steps, paving, kerb, bed, mound).
      const m = addMesh(s, s.group, mergeParts(P.site), s.site, true, null);
      m.rotation.y = -s.yaw;
      // Light-shadow fans behind the kerb and fallen blocks (multiply, night only).
      const G = (x, z) => groundAt(s.base.x + x, s.base.z + z) - s.base.y;
      s.fanMat = createFanMaterial();
      s.mats.push(s.fanMat);
      const fan = addMesh(s, s.group, buildFanGeometry(P.casters, G, LIGHT_SETTLED_Y), s.fanMat, false, null);
      fan.receiveShadow = false;
      fan.rotation.y = -s.yaw;
      fan.renderOrder = 2;
      fan.visible = false;
      s.fan = fan;
      P.casters.length = 0;
    }
    s.built++;
  }

  /**
   * Top of the drawn sand round a spire (world y), or -Infinity away from one. The only source
   * of the standing height there: the mesh is built from the same field (courtSand.js).
   */
  const sandTopAt = (x, z) => {
    for (let i = 0; i < spires.length; i++) {
      const s = spires[i];
      const dx = x - s.base.x, dz = z - s.base.z;
      if (dx * dx + dz * dz > SAND_R * SAND_R) continue;
      return s.sandField ? s.base.y + s.sandField.top(dx, dz) : -Infinity;
    }
    return -Infinity;
  };
  // Both ground readers include the drifts, so feet, prints, shadow, camera and saves agree.
  const heightWithDrifts = (x, z) => {
    const y = sandTopAt(x, z);
    return y === -Infinity ? heightBefore(x, z) : Math.max(groundAt(x, z), y);
  };
  const groundWithDrifts = bareGround ? (x, z) => Math.max(bareGround(x, z), sandTopAt(x, z)) : null;
  if (groundWithDrifts) scatter.groundAt = groundWithDrifts;
  world.heightAt = heightWithDrifts;

  // Beam and shaft glow: one instanced additive billboard each per spire.
  const beamGeo = buildBeamGeometry(SPIRE.beamLength);
  const beamBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const beamParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => beamBase.setXYZ(i, s.top.x, s.top.y, s.top.z));
  beamGeo.setAttribute('iBase', beamBase);
  beamGeo.setAttribute('iParams', beamParams);
  beamGeo.instanceCount = spires.length;
  const viewUniforms = { uTanHalfFov: { value: 0.6 }, uViewportH: { value: 900 } };
  const stormUniform = { value: 0 };
  const beamUniforms = {
    ...viewUniforms,
    uLength: { value: SPIRE.beamLength },
    uTime: timeUniform,
    uStorm: stormUniform,
    uNight: nightU,
    uExposure: atmo.uExposure,
    uWind: { value: new THREE.Vector2(Math.cos(0.5236), Math.sin(0.5236)) },
    uNoise3: { value: getBeaconNoise() },
  };
  let beamMat = createBeamMaterial({ tier, uniforms: beamUniforms });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.name = 'beacon-beams';
  beam.frustumCulled = false;
  beam.renderOrder = 5;
  scene.add(beam);

  // Lantern glow sprites in the throats.
  const lanternGeo = buildLanternGlowGeometry();
  const lanternBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const lanternParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => lanternBase.setXYZ(i, s.top.x, s.top.y - 1.4, s.top.z));
  lanternGeo.setAttribute('iBase', lanternBase);
  lanternGeo.setAttribute('iParams', lanternParams);
  lanternGeo.instanceCount = spires.length;
  const lanternMat = createLanternGlowMaterial({ ...viewUniforms, uStorm: stormUniform, uNight: nightU, uExposure: atmo.uExposure });
  const lantern = new THREE.Mesh(lanternGeo, lanternMat);
  lantern.name = 'beacon-lanterns';
  lantern.frustumCulled = false;
  lantern.renderOrder = 6;
  scene.add(lantern);

  const glowGeo = buildGlowGeometry();
  const glowBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const glowParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => glowBase.setXYZ(i, s.base.x, s.base.y + SPIRE.pedestalTop, s.base.z));
  glowGeo.setAttribute('iBase', glowBase);
  glowGeo.setAttribute('iP', glowParams);
  glowGeo.instanceCount = spires.length;
  const glowMat = new THREE.ShaderMaterial({
    name: 'sandwake-beacon-shaft-glow',
    uniforms: {
      ...viewUniforms,
      uR0: { value: circum(SPIRE.baseSide) },
      uR1: { value: circum(SPIRE.topSide) },
      uStorm: stormUniform,
      uExposure: atmo.uExposure,
    },
    vertexShader: GLOW_VERT,
    fragmentShader: GLOW_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const shaftGlow = new THREE.Mesh(glowGeo, glowMat);
  shaftGlow.name = 'beacon-shaft-glow';
  shaftGlow.frustumCulled = false;
  shaftGlow.renderOrder = 5;
  scene.add(shaftGlow);

  // One light on the axis of the nearest lit (or waking) spire, inside the shaft: the stone
  // stays dark (N.L < 0 on its faces) while the court, steps, hoop underside, the Caller and
  // the dune faces turned toward the spire are lit. Always present so programs never recompile.
  const light = new THREE.PointLight(LIGHT_COL, 0, LIGHT_RANGE, 2);
  light.name = 'beacon-light';
  scene.add(light);

  // The Caller's shadow from the beacon light (one quad, placed each frame).
  const callerShadowMat = createCallerShadowMaterial();
  const callerShadowGeo = buildCallerShadowGeometry();
  const callerShadow = new THREE.Mesh(callerShadowGeo, callerShadowMat);
  callerShadow.name = 'beacon-caller-shadow';
  callerShadow.frustumCulled = false;
  callerShadow.renderOrder = 2;
  callerShadow.visible = false;
  scene.add(callerShadow);

  // Near beam column (volumetric, under 110 m) and motes (High+), for the nearest lit spire.
  const nearGeo = buildNearColumnGeometry();
  let nearMat = createNearColumnMaterial({ tier, uniforms: beamUniforms });
  const nearBeam = new THREE.Mesh(nearGeo, nearMat);
  nearBeam.name = 'beacon-beam-near';
  nearBeam.frustumCulled = false;
  nearBeam.renderOrder = 5;
  nearBeam.visible = false;
  scene.add(nearBeam);
  const moteGeo = buildMoteGeometry();
  const moteMat = createMoteMaterial(beamUniforms);
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.name = 'beacon-motes';
  motes.frustumCulled = false;
  motes.renderOrder = 6;
  motes.visible = false;
  scene.add(motes);

  // Far LOD: all seven spires in one instanced draw beyond FAR_START.
  const farGeo = buildFarGeometry();
  const farBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const farDim = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4);
  const farParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => {
    farBase.setXYZ(i, s.base.x, s.base.y + SPIRE.pedestalTop, s.base.z);
    farDim.setXYZW(i, s.H + 0.5 + s.look.lantern * 0.8, s.look.sideFoot, s.look.sideTop, s.hoopY);
  });
  farGeo.setAttribute('iBase', farBase);
  farGeo.setAttribute('iDim', farDim);
  farGeo.setAttribute('iHoop', farParams);
  farGeo.instanceCount = spires.length;
  const farMat = createFarMaterial(viewUniforms, /** @type {any} */ (world).atmo?.uniforms ?? {});
  const farMesh = new THREE.Mesh(farGeo, farMat);
  farMesh.name = 'beacon-far';
  farMesh.frustumCulled = false;
  farMesh.renderOrder = 1;
  scene.add(farMesh);


  // Events --------------------------------------------------------------------------------
  const offLit = events.on('beacon:lit', (e) => {
    const s = spires.find((sp) => sp.id === e?.id);
    if (s) s.pending = true;
  });
  let finaleAt = -1;
  let now = 0;
  /** Time the seventh spire was lit this session (storm clearing), -1 none. */
  let allLitAt = -1;
  const offComplete = events.on('game:complete', () => {
    finaleAt = now;
  });
  const offStart = events.on('game:start', () => {
    finaleAt = -1;
    allLitAt = -1;
  });
  const offQuality = events.on('quality:change', () => {
    ensureMasonry(ctx.renderer, masonSize(ctx.quality?.preset ?? ctx.quality?.name));
    const t2 = tierNow();
    if (t2 === tier) return;
    tier = t2;
    for (const s of spires) for (const m of s.mats) m.needsUpdate = true;
    beamMat.dispose();
    beamMat = createBeamMaterial({ tier, uniforms: beamUniforms });
    beam.material = beamMat;
    nearMat.dispose();
    nearMat = createNearColumnMaterial({ tier, uniforms: beamUniforms });
    nearBeam.material = nearMat;
  });
  // True while any spire is mid-ignition or was lit this session (not restored).
  let liveLit = false;

  // The particle system is created after this one, so the dust look registers on first use.
  let dustRegistered = false;
  function ensureDust() {
    const ps = ctx.systems.particles;
    if (!ps) return false;
    if (!dustRegistered) {
      ps.register('beacon-dust', {
        count: 2, life: 6, size0: 1.6, size1: 6, speed: 0.6, up: 0.5, spread: 0.6, inherit: 1,
        drag: 0.6, gravity: 0.12, windFollow: 0.5, alpha: 0.16, color: [0.66, 0.5, 0.34],
      });
      dustRegistered = true;
    }
    return true;
  }
  const dustPos = { x: 0, y: 0, z: 0 };
  const dustVel = { x: 0, y: 0, z: 0 };
  function dustRing(s) {
    if (!ensureDust()) return;
    const n = 24;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      dustPos.x = s.base.x + c * 5.6;
      dustPos.y = s.base.y + 0.6;
      dustPos.z = s.base.z + sn * 5.6;
      dustVel.x = c * 9;
      dustVel.y = 0.8;
      dustVel.z = sn * 9;
      ctx.systems.particles.emit('beacon-dust', dustPos, dustVel);
    }
  }

  /** Find the state entry for a spire (no allocation). */
  function entry(id) {
    const list = state.objectives.beacons;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function countLit() {
    let n = 0;
    for (const b of state.objectives.beacons) if (b.lit) n++;
    return n;
  }

  /**
   * Light one beacon now (as if woken): emits `beacon:lit` (objectives records it).
   * @param {string} id
   * @returns {boolean} false if unknown id or already lit
   */
  function light1(id) {
    const b = entry(id);
    if (!b || b.lit) return false;
    // Objectives owns the lit / known / litCount state (it handles beacon:lit).
    events.emit('beacon:lit', { id, litCount: countLit() + 1, total: BEACON_TOTAL });
    if (countLit() === BEACON_TOTAL && allLitAt < 0) allLitAt = now;
    return true;
  }

  if (ctx.debug) {
    /** Debug: light a single spire by id. */
    ctx.debug.lightBeacon = light1;
    /** Debug: hold an unlit spire part-way woken (seam filled to `p`); a negative `p` releases it. */
    ctx.debug.wakeProgress = (id, p) => {
      const s = spires.find((sp) => sp.id === id);
      if (!s) return;
      s.pin = p < 0 ? -1 : Math.min(0.999, p);
      if (p < 0) s.ignPin = -1;
    };
    /** Debug: light a spire if needed and hold its ignition clock at `seconds` (released by wakeProgress(id, -1)). */
    ctx.debug.igniteAt = (id, seconds) => {
      const s = spires.find((sp) => sp.id === id);
      if (!s) return;
      light1(id);
      s.ignPin = Math.max(0, seconds);
      if (s.ign === Infinity) s.ign = s.ignPin;
    };
  }

  // Interaction ---------------------------------------------------------------------------
  let promptShown = false;
  const local = { x: 0, z: 0 };
  const PED_R = circum(PED_SIDES[0]) + 0.12;

  function toLocal(s, x, z) {
    const dx = x - s.base.x;
    const dz = z - s.base.z;
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    // Inverse of the group's Y rotation.
    local.x = dx * c - dz * sn;
    local.z = dx * sn + dz * c;
  }

  /**
   * Is (x, y, z) inside a tower or its steps, grown by `pad` metres? For the foot camera, which
   * stood inside the lantern niche when the Caller had his back to the wall.
   */
  function solidAt(x, y, z, pad = 0.3) {
    for (const s of spires) {
      const dx = x - s.base.x;
      const dz = z - s.base.z;
      if (dx * dx + dz * dz > 49) continue;
      const up = y - s.base.y;
      if (up > SPIRE.pedestalTop + s.H + pad) return false;
      let side = PED_SIDES[2];
      if (up < TIERS[0].y1 + pad) side = PED_SIDES[0];
      else if (up < TIERS[1].y1 + pad) side = PED_SIDES[1];
      else if (up > SPIRE.pedestalTop + pad) side = planApothem(s.plan, up - SPIRE.pedestalTop) * 2 * Math.sqrt(3);
      toLocal(s, x, z);
      return triangleSdf(local.x, local.z, circum(side)) < pad;
    }
    return false;
  }

  /** Keep the walking Caller out of the pedestal (rounded-triangle collider). */
  function collide(s) {
    const p = state.player.position;
    toLocal(s, p.x, p.z);
    const PR = 0.35;
    const d = triangleSdf(local.x, local.z, PED_R) - PR;
    if (d >= 0) return;
    const e = 0.01;
    let gx = triangleSdf(local.x + e, local.z, PED_R) - triangleSdf(local.x - e, local.z, PED_R);
    let gz = triangleSdf(local.x, local.z + e, PED_R) - triangleSdf(local.x, local.z - e, PED_R);
    const gl = Math.hypot(gx, gz) || 1;
    gx /= gl;
    gz /= gl;
    // Back to world space (forward Y rotation).
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const wx = gx * c + gz * sn;
    const wz = -gx * sn + gz * c;
    p.x -= wx * d;
    p.z -= wz * d;
    const v = state.player.velocity;
    const vn = v.x * wx + v.z * wz;
    if (vn < 0) {
      v.x -= wx * vn;
      v.z -= wz * vn;
    }
  }

  function setPrompt(on) {
    if (on === promptShown) return;
    promptShown = on;
    if (on) events.emit('ui:prompt', PROMPT);
    else events.emit('ui:prompt:clear', { id: PROMPT.id });
  }

  // Per-frame -----------------------------------------------------------------------------
  const ign = { seam: 0, ring: 0, grow: 0, pulse: 1 };
  const fin = { pulse: 1, width: 1, band: -1, ring: 1 };

  const lp = { y: 0, k: 0 };
  const v3 = new THREE.Vector3();
  const pPos = { x: 0, y: 0, z: 0 };
  const pVel = { x: 0, y: 0, z: 0 };
  let sandRegistered = false;
  /** Sun-lit sand falling from the hoop (Medium+, spec B7). */
  function emitSand(s, n, spread) {
    const ps = ctx.systems.particles;
    if (!ps || tier < 1) return;
    if (!sandRegistered) {
      const c = s.stone.userData.uniforms.uSand.value;
      ps.register('beacon-sand', {
        count: 1, life: 3.2, size0: 0.22, size1: 0.7, speed: 0.12, up: 0, spread: 0.25, inherit: 1,
        drag: 0.25, gravity: -9.8, windFollow: 0.15, alpha: 0.55, color: [c.r, c.g, c.b],
      });
      sandRegistered = true;
    }
    const R = s.look.hoopR;
    for (let k = 0; k < n; k++) {
      // The low side of the tilted hoop is at +z in the tilt frame.
      const a = (Math.random() - 0.5) * spread;
      v3.set(Math.sin(a) * R, RING_DROP + s.look.hoopBand / 2, Math.cos(a) * R);
      // Ignore the spin: sand spills from wherever the low side is.
      v3.applyAxisAngle(X_AXIS, s.ringTilt.rotation.x);
      v3.y += s.ringTilt.position.y;
      s.body.localToWorld(v3);
      pPos.x = v3.x;
      pPos.y = v3.y;
      pPos.z = v3.z;
      ps.emit('beacon-sand', pPos, pVel);
    }
  }
  /** Dust jumps off every string course when the lantern catches (Medium+). */
  function stringDust(s) {
    if (tier < 1 || !ensureDust()) return;
    for (const st of s.plan.stages) {
      if (st.last) continue;
      for (let k = 0; k < 3; k++) {
        const a = Math.random() * Math.PI * 2;
        const r = planApothem(s.plan, st.y1) * 1.4;
        v3.set(Math.cos(a) * r, st.y1, Math.sin(a) * r);
        s.body.localToWorld(v3);
        dustPos.x = v3.x;
        dustPos.y = v3.y;
        dustPos.z = v3.z;
        dustVel.x = Math.cos(a) * 1.5;
        dustVel.y = 0.4;
        dustVel.z = Math.sin(a) * 1.5;
        ctx.systems.particles.emit('beacon-dust', dustPos, dustVel);
      }
    }
  }

  return {
    /** Spire world positions and ids (read-only), in pitch order. */
    spires: Object.freeze(spires.map((s) => Object.freeze({ id: s.id, x: s.base.x, y: s.base.y, z: s.base.z }))),
    /** Light every unlit beacon (debug and scripted use); the finale follows from objectives. */
    lightAll() {
      for (const s of spires) light1(s.id);
    },
    lightBeacon: light1,
    solidAt,
    /** Does blown sand lie over the stone at a spire here (deeper than the paving stands proud)? */
    sandCovers: (x, z) => sandTopAt(x, z) > groundAt(x, z) + PAVE_LIFT,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      timeUniform.value = t % 1000;
      pumpMasonry(state.mode === 'title' ? 8 : 3);
      const mode = state.mode;
      const player = state.player.position;
      const e = world.sunDir.y;
      const night = 1 - Math.min(1, Math.max(0, (e + 0.12) / 0.14));
      nightU.value = night;
      const dusk = (1 - night) * (1 - smoothstep(0.0, 0.2, e));
      // Dormant breath: a night thing (display value 0.05 or less at dusk).
      const hum = 0.09 * night + 0.012 * dusk;

      const holding = mode === 'foot' && ctx.input?.down?.('KeyE');
      let wantPrompt = false;
      let lightSpire = null;
      let lightD2 = Infinity;
      const cam = camera.position;
      // Seconds since game:complete; a finale restored from a save is long settled.
      const finS = finaleAt >= 0 ? t - finaleAt : state.objectives.complete && !liveLit ? Infinity : -1;
      let anyLive = false;

      // Lazy construction: one piece per frame for the nearest unbuilt spire in range.
      let next = null;
      let nextD2 = BUILD_DISTANCE * BUILD_DISTANCE;
      for (const s of spires) {
        if (s.built >= BUILD_STEPS) continue;
        const d2 = (s.base.x - cam.x) ** 2 + (s.base.z - cam.z) ** 2;
        if (d2 < nextD2) {
          nextD2 = d2;
          next = s;
        }
      }
      if (next) buildStep(next);

      for (let i = 0; i < spires.length; i++) {
        const s = spires[i];
        const b = entry(s.id);
        const lit = !!b?.lit;
        const dx = player.x - s.base.x;
        const dz = player.z - s.base.z;
        const dist = Math.hypot(dx, dz);

        // Near event with hysteresis.
        const near = mode !== 'title' && nextNear(s.near, dist);
        if (near && !s.near) events.emit('beacon:near', { id: s.id });
        s.near = near;

        if (mode === 'foot' && dist < 9) collide(s);

        // Waking: within 4.5 m of the axis, or close beside the pedestal anywhere round it.
        let inReach = false;
        if (mode === 'foot' && !lit && dist < 12) {
          toLocal(s, player.x, player.z);
          inReach = dist <= WAKE.radius || triangleSdf(local.x, local.z, PED_R) <= WAKE.pedestalReach;
        }
        if (inReach) wantPrompt = true;
        if (!lit && s.pin >= 0) {
          s.progress = s.pin;
        } else if (!lit) {
          const p = stepWakeProgress(s.progress, inReach && !!holding, dt);
          if (p !== s.progress) {
            s.progress = p;
            events.emit('beacon:wake:progress', { id: s.id, p });
            if (p >= 1) light1(s.id);
          }
        }

        // Visual state from `lit`.
        if (b?.lit && s.ign < 0) {
          s.ign = s.pending ? 0 : Infinity;
          s.fill0 = s.progress;
          s.dusted = !s.pending;
          s.curtain = !s.pending;
        } else if (!b?.lit && s.ign >= 0) {
          s.ign = -1;
          s.progress = 0;
          s.dusted = false;
          s.curtain = false;
        }
        s.pending = false;
        if (s.ign >= 0 && s.ign !== Infinity) {
          s.ign = s.ignPin >= 0 ? s.ignPin : s.ign + dt;
          anyLive = true;
        }
        if (s.ign >= 0) ignition(s.ign, ign);
        else {
          ign.seam = 0;
          ign.ring = 0;
          ign.grow = 0;
          ign.pulse = 1;
        }
        if (s.ign >= 0.4 && !s.curtain) {
          s.curtain = true;
          emitSand(s, 60, 2.2);
        }
        if (s.ign >= 1.2 && !s.dusted) {
          s.dusted = true;
          dustRing(s);
          stringDust(s);
        }
        finaleBeam(s.ign >= 0 ? finS : -1, s.order, fin);

        // LOD: near masonry within NEAR_LOD, plain stages beyond, dithered into each other over
        // LOD_BAND; beyond FAR_START the one-draw far LOD (farSpire.js) carries the silhouette.
        const cd2 = (s.base.x - cam.x) ** 2 + (s.base.z - cam.z) ** 2;
        const cd = Math.sqrt(cd2);
        const hasNear = s.built >= 6;
        const fadeT = hasNear ? smoothstep(NEAR_LOD[tier] - LOD_BAND, NEAR_LOD[tier], cd) : 1;
        const isFar = cd > FAR_START;
        const band = fadeT > 0 && fadeT < 1;
        for (const m of s.nearM) m.visible = hasNear && (m === s.nearStoneM ? fadeT < 1 : fadeT < 0.5);
        for (const m of s.midM) m.visible = !isFar && (m === s.midStoneM ? fadeT > 0 : fadeT >= 0.5);
        s.ringTilt.visible = !isFar;
        s.stone.userData.uniforms.uLodFade.value = band ? fadeT : 0;
        s.stoneMid.userData.uniforms.uLodFade.value = band ? fadeT - 1 : 0;
        farParams.setXYZW(i, s.look.hoopR, s.look.hoopBand, smoothstep(FAR_START - FAR_FADE, FAR_START, cd), 0);

        // Seam, glass, bronze and court light (display values over the exposure).
        const on = s.ign >= 0;
        const fill = on ? s.fill0 + (1 - s.fill0) * ign.seam : s.progress;
        const fillY = on && ign.seam >= 1 ? 1e5 : wakeFillY(fill, s.H);
        const flick = on ? settleFlicker(s.ign, t) : 1;
        const pulse = ign.pulse * fin.pulse;
        // Body below the clip; only the head piece (x2) clips (bloom threshold 1.5).
        const seamV = on || s.progress > 0 ? 1.3 * flick * (0.85 + 0.15 * fin.pulse) : 0;
        const su = s.stone.userData.uniforms;
        su.uFillY.value = fillY;
        su.uSeamV.value = seamV;
        su.uLit.value = ign.seam;
        su.uBounce.value = 0.2 * ign.seam * night;
        s.site.userData.uniforms.uCourtGlow.value = 2 * ign.seam * night;
        const gu = s.glass.userData.uniforms;
        gu.uFillY.value = fillY;
        gu.uSeamV.value = seamV;
        gu.uHum.value = hum * (1 - ign.seam);
        gu.uNicheV.value = 1.1 * ign.seam * flick;
        gu.uThroat.value = lanternLevel(s.ign) * flick * fin.pulse;
        if (on) gu.uPlate.value.setScalar(plateLevel(1, true));
        else {
          gu.uPlate.value.setScalar(0);
          if (s.progress > 0) {
            toLocal(s, player.x, player.z);
            let best = 0;
            let bd = -Infinity;
            for (let k = 0; k < 3; k++) {
              const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
              const d = local.x * Math.cos(fa) + local.z * Math.sin(fa);
              if (d > bd) {
                bd = d;
                best = k;
              }
            }
            gu.uPlate.value.setComponent(best, plateLevel(s.progress, false));
          }
        }
        s.bronze.userData.uniforms.uUnder.value = 3 * seamV * ign.seam;

        // Ring: tilted and still when dormant; levels and turns when lit.
        const level = ign.ring;
        s.spin += dt * RING_SPEED * level * fin.ring;
        s.ringTilt.rotation.set(RING_TILT * (1 - level), s.spin, 0, 'XYZ');
        const tremble = !lit && s.progress > 0 && inReach && holding ? 0.002 : 0;
        s.ringTilt.position.set(tremble * Math.sin(t * 91.3), s.hoopY - RING_DROP + tremble * Math.sin(t * 77.1), tremble * Math.sin(t * 83.7));
        // A thin stream of sand from the hoop's low side while the spire is being woken.
        if (!on && s.progress > 0 && s.progress < 1 && ((inReach && holding) || s.pin >= 0) && cd2 < 300 * 300) {
          s.sandT += dt * 12;
          const n = Math.floor(s.sandT);
          if (n > 0) {
            s.sandT -= n;
            emitSand(s, Math.min(n, 3), 0.5);
          }
        }

        beamParams.setXYZW(i, on ? ign.grow : 0, pulse * flick, fin.width, fin.band);
        lanternParams.setXYZW(i, on ? lanternLevel(s.ign) * 0.5 * flick * fin.pulse : 0, 0, 0, 0);
        glowParams.setXYZW(i, on ? (0.4 + 0.6 * ign.seam) * (0.8 + 0.2 * pulse) : s.progress > 0 ? 0.35 : 0, fill, s.H + 0.5 + s.look.lantern * 0.6, 0);

        // The light goes to the nearest lit or waking spire.
        if (on || s.progress > 0) {
          if (cd2 < lightD2) {
            lightD2 = cd2;
            lightSpire = s;
            lightSpire.lightSeam = ign.seam;
            lightSpire.lightPulse = 1 + 0.3 * (pulse - 1);
            lightSpire.lightFlick = flick;
          }
        }
      }
      liveLit = anyLive;
      beamParams.needsUpdate = true;
      farParams.needsUpdate = true;
      lanternParams.needsUpdate = true;
      glowParams.needsUpdate = true;
      setPrompt(wantPrompt);

      for (const s of spires) if (s.fan) s.fan.visible = false;
      callerShadow.visible = false;
      if (lightSpire && lightD2 < 1500 * 1500) {
        const ls = lightSpire;
        lightPlacement(ls.progress, ls.lightSeam ?? 0, ls.ign >= 0, ls.H, lp);
        light.position.set(ls.base.x, ls.base.y + lp.y, ls.base.z);
        light.intensity = LIGHT_I * lp.k * (ls.lightPulse ?? 1) * (ls.lightFlick ?? 1) * (0.03 + 0.97 * night);
        light.distance = world.storm > 0.5 ? LIGHT_RANGE / 2 : LIGHT_RANGE;
        // Shadows thrown by the beacon light: fans behind the kerb and fallen blocks, and the
        // Caller's own when on foot near the spire.
        if (night > 0.05 && light.intensity > 0.5) {
          if (ls.fan && lightD2 < 400 * 400) {
            ls.fan.visible = true;
            ls.fanMat.uniforms.uK.value = shadowStrength(light.intensity, 9, night) * clamp01((lp.y - 2) / 3);
          }
          const pp = state.player.position;
          const dx = pp.x - ls.base.x;
          const dz = pp.z - ls.base.z;
          const pd = Math.hypot(dx, dz);
          if (mode === 'foot' && pd > 3 && pd < 30) {
            const u = callerShadowMat.uniforms;
            const gy = Math.max(groundAt(pp.x, pp.z) + 0.07, pp.y);
            u.uFoot.value.set(pp.x, gy, pp.z);
            u.uDir.value.set(dx / pd, dz / pd);
            u.uLen.value = Math.min(9, (1.75 * pd) / Math.max(0.8, lp.y - 1.75));
            u.uK.value = shadowStrength(light.intensity, Math.hypot(pd, lp.y - 1), night);
            callerShadow.visible = u.uK.value > 0.02;
          }
        }
      } else {
        light.intensity = 0;
      }
      // Near beam column and motes on the nearest lit spire within reach.
      {
        let ns = null;
        let nd = Infinity;
        for (const s of spires) {
          if (s.ign < 0) continue;
          const d = Math.hypot(s.top.x - cam.x, s.top.z - cam.z);
          if (d < nd) {
            nd = d;
            ns = s;
          }
        }
        const f = ns && tier >= 1 ? 1 - smoothstep(NEAR_FADE.in, NEAR_FADE.out, nd) : 0;
        nearBeam.visible = f > 0;
        motes.visible = f > 0 && tier >= 2;
        if (ns && f > 0) {
          ignition(ns.ign, ign);
          finaleBeam(ns.ign >= 0 ? finS : -1, ns.order, fin);
          const nu = nearMat.uniforms;
          nu.uBase.value.copy(ns.top);
          nu.uWidth.value = fin.width;
          nu.uGrow.value = ign.grow;
          nu.uPulse.value = ign.pulse * fin.pulse * settleFlicker(ns.ign, t);
          nu.uBand.value = fin.band;
          nu.uFade.value = f;
          const mu = moteMat.uniforms;
          mu.uBase.value.copy(ns.top);
          mu.uWidth.value = fin.width;
          mu.uFade.value = f * ign.grow;
        }
      }

      viewUniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const size = ctx.renderer.getDrawingBufferSize(drawSize);
      viewUniforms.uViewportH.value = size.y;
      if (state.objectives.complete && allLitAt < 0) allLitAt = t - 10; // restored finale: clear at once
      if (!state.objectives.complete && countLit() < BEACON_TOTAL) allLitAt = -1;
      stormUniform.value = beamStorm(world.storm, allLitAt >= 0 ? t - allLitAt : -1);
    },
    dispose() {
      offLit();
      offComplete();
      offStart();
      offQuality();
      setPrompt(false);
      if (world.heightAt === heightWithDrifts) world.heightAt = heightBefore;
      if (groundWithDrifts && scatter.groundAt === groundWithDrifts) scatter.groundAt = bareGround;
      for (const s of spires) {
        scene.remove(s.group);
        for (const g of s.owned) g.dispose();
        for (const m of s.mats) m.dispose();
      }
      scene.remove(beam, light, shaftGlow, lantern, callerShadow, nearBeam, motes, farMesh);
      for (const x of [callerShadowGeo, callerShadowMat, nearGeo, nearMat, moteGeo, moteMat, farGeo, farMat]) x.dispose();
      beamGeo.dispose();
      beamMat.dispose();
      lanternGeo.dispose();
      lanternMat.dispose();
      glowGeo.dispose();
      glowMat.dispose();
    },
  };
}
