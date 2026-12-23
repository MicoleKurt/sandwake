/**
 * The Caller: the player character (PLAN 1, 3.3, 4; WP2 spec 1; character-direction.md).
 *
 * A lean adult about 1.78 m tall in dark fitted, hand-made gear: an uncovered head with short
 * dark hair built from layered hair cards and a plain original face; a hip-length jerkin of
 * oiled umber leather (princess seams, stitched welts, side lacing) over a charcoal woven
 * undershirt; laced bracers and fingerless gloves; a wide woven belt with two pouches and a
 * coiled tether line with a brass hook at the right hip; a narrow crimson sash knotted at the
 * left hip with one long tail; fitted trousers with quilted knee patches; soft knee-high boots
 * wrapped at the ankle. Over it a long, weathered ochre-brown cloak, fastened at the left
 * shoulder with a bone toggle, open at the front, falling to mid-calf with a frayed hem: a
 * rigid skinned yoke over the shoulders (teal thread on the shoulder seams) and a verlet cloth
 * below it (cloth.js). The bone horn is slung across the back on a braided strap, mouthpiece
 * over the right shoulder. States: a soft cowl bunched at the neck, raised as a hood with a
 * face wrap in storms (world.storm above 0.3); brass goggles on the forehead, worn over the
 * eyes while riding and in storms.
 *
 * Rig: one `THREE.Skeleton`. Every part is built in the rest pose in rig space, given skin
 * weights (smooth blends across shoulders, elbows, wrists, waist, neck, hips, knees and
 * ankles) and merged into one `SkinnedMesh` per material. The horn swap between the back and
 * the hand, and the goggles on the brow or over the eyes, are done by scaling small bones; the
 * hood, cowl and hair are separate meshes toggled by visibility.
 *
 * Animation is procedural and distance driven: a gait phase advanced by ground speed, foot
 * targets from a stance/swing cycle whose stance length equals the distance the body travels
 * (feet do not slide), planted feet locked in world space, two-bone leg IK onto the terrain
 * from `ctx.world.heightAt` (slope-aware feet and pelvis), FK arms, spine and head with
 * exponential smoothing. Layers: idle (breathing, weight shift, strap gesture), walk/jog/run,
 * jump and land, slope slide, horn raise (F held or `horn:*` events), mounting and the braced
 * riding stance.
 *
 * Rider space: origin at the feet, +Y up, -Z forward, +X the Caller's right.
 * @module player/riderMesh
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createClothRig, CLOTH_BUDGET, SPHERE, CAPSULE } from './cloth.js';
import { createSlungGear } from './cape/slung.js';
import { shadowHints } from '../world/shadows.js';
import { createCallerHead } from './head/head.js';
import { wornGoggleOrigin, wornStrapPath } from './head/hairGoggle.js'; // v2/face hook
import { dismountPose, dismountWeight } from '../rideRig/dismountPose.js'; // v2-play
import { padPoint, hideGap, BOOTS } from '../rideRig/footing.js'; // v3-rider
import { patchBodyShader, tuneBodyMaterials, updateBodyUniforms, setBodyTier, bodyTier } from './body/shading.js';
import { hemJitterBand } from './body/drape.js';
import { createPosture } from './body/posture.js';
import { bootRadius, shaftY, FOOT, SOLE, HOOD_KEYS, hoodRelief } from './body/forms.js';
import {
  LEG, createParams, gaitParams, terrainParams, footGroundClamp, footPose, pelvisCurve, pelYawAmp, armPose,
  createGroundSpeed, updateGroundSpeed, createFeet, createFeetInput, updateFeet, resetFeet, stepLean, liftFoot, armShift,
  LATCH, BRAKE, INITIATE, SAND_SINK, stepLatch, brakeParams, pelvisBase, swayCurve, listCurve, chestLag, sandSink, stepSpring, stepCritical, rollAnkle,
  STANCE, SWING,
} from './body/gait.js';
import { createSandPattern, resetSandPattern, fadeSandPattern, applySandPattern } from './body/sandPattern.js'; // v3-gait

const CONV = {
  /** Ankle height above the sole, metres. */
  ankleH: 0.08,
  /** Thigh and shin lengths, metres. */
  thigh: 0.43,
  shin: 0.42,
  /** Pelvis height standing, metres. */
  pelvisY: 0.95,
  /** Robe hem ring heights, metres. */
  hemTopY: 0.95,
  hemBottomY: 0.34,
  /** Pose smoothing and layer blend rates, 1/s. */
  smooth: 14,
  blend: 8,
};

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

// ---------------------------------------------------------------------------------------
// Gait maths (pure, tested).

const gaitTmp = createParams();

/**
 * Step length (foot to other foot) for a gait speed: the table of docs/specs/v2-motion.md
 * section 4 with the v2-play columns (1.44 m at 4.25 m/s, 2.07 m at 7.65 m/s, 2.13 m from 9).
 * @param {number} v speed, m/s
 */
export function stepLength(v) {
  return gaitParams(v, gaitTmp).step;
}

/**
 * Advance the gait phase: one step per half cycle, so the phase gains exactly 2*pi for
 * every two step lengths travelled.
 * @param {number} phi current phase, radians
 * @param {number} v speed, m/s
 * @param {number} dt seconds
 */
export function advanceGait(phi, v, dt) {
  return phi + (Math.PI * v * dt) / stepLength(v);
}

/**
 * Pull the phase toward the nearest footfall (a multiple of pi). Kept for compatibility; no
 * longer called (the feet own the footfalls, v2-motion 9.1).
 * @param {number} phi
 * @param {number} gain 0..1
 */
export function phaseLock(phi, gain) {
  const k = Math.round(phi / Math.PI) * Math.PI;
  return phi + (k - phi) * gain;
}

/**
 * Half the ankle excursion under the body (metres, (Lf + Lb) / 2) and the duty factor (the
 * share of the cycle a foot is planted) for a gait speed (v2-motion section 4).
 * @param {number} v speed, m/s
 * @param {{ reach: number, stance: number }} [out]
 * @returns {{ reach: number, stance: number }}
 */
export function stanceShape(v, out = { reach: 0, stance: 0 }) {
  gaitParams(v, gaitTmp);
  out.reach = (gaitTmp.Lf + gaitTmp.Lb) / 2;
  out.stance = gaitTmp.beta;
  return out;
}

/**
 * Foot position along the cycle, in the body frame.
 * @param {number} u cycle position 0..1 (0 = heel strike)
 * @param {number} stance stance fraction
 * @param {number} reach half excursion, metres
 * @param {number} lift swing height, metres
 * @param {number} kick extra early-swing heel lift (running), metres
 * @param {{f: number, h: number, planted: boolean, w: number}} out  f forward offset, h height
 */
export function footCycle(u, stance, reach, lift, kick, out) {
  if (u < stance) {
    out.f = reach * (1 - (2 * u) / stance);
    out.h = 0;
    out.planted = true;
    out.w = u / stance;
  } else {
    const w = (u - stance) / (1 - stance);
    const e = Math.pow(w, 1.15);
    out.f = -reach + 2 * reach * e * e * (3 - 2 * e);
    out.h = lift * Math.pow(Math.sin(Math.PI * w), 0.8) + kick * Math.sin(Math.PI * Math.min(1, w * 1.6));
    out.planted = false;
    out.w = w;
  }
  return out;
}

/**
 * Two-bone IK angles: the angle between the thigh and the hip-to-ankle line, and the knee
 * flexion (0 = straight), for bone lengths a, b and a target distance d (clamped to reach).
 * @param {number} a @param {number} b @param {number} d
 * @param {{ hip: number, knee: number, d: number }} [out]
 * @returns {{ hip: number, knee: number, d: number }}
 */
export function twoBoneAngles(a, b, d, out = { hip: 0, knee: 0, d: 0 }) {
  const dd = clamp(d, Math.abs(a - b) + 1e-4, a + b - 1e-4);
  out.hip = Math.acos(clamp((a * a + dd * dd - b * b) / (2 * a * dd), -1, 1));
  out.knee = Math.PI - Math.acos(clamp((a * a + b * b - dd * dd) / (2 * a * b), -1, 1));
  out.d = dd;
  return out;
}

/**
 * The state argument of `update(dt, state)`: the game state when given one, else ctx.state
 * (the system signature passes the elapsed time `t` there).
 * @template S
 * @param {unknown} arg
 * @param {S} fallback
 * @returns {S}
 */
export function resolveState(arg, fallback) {
  return arg && typeof arg === 'object' && /** @type {any} */ (arg).player ? /** @type {S} */ (arg) : fallback;
}

/**
 * The rider's origin while riding: the saddle surface under WP1's seat point
 * (seat = saddle + saddleUp * SEAT_HEIGHT).
 * @param {{x: number, y: number, z: number}} seat
 * @param {{x: number, y: number, z: number}} up unit saddle normal
 * @param {{x: number, y: number, z: number}} out
 */
export function saddleOrigin(seat, up, out) {
  out.x = seat.x - up.x * SEAT_HEIGHT;
  out.y = seat.y - up.y * SEAT_HEIGHT;
  out.z = seat.z - up.z * SEAT_HEIGHT;
  return out;
}

/** Leg sides: -1 left, +1 right. */
const SIDES = [-1, 1];

/** Seat point height above the saddle surface (WP1: seat = saddle + saddleUp * 0.9). */
const SEAT_HEIGHT = 0.9;

// ---------------------------------------------------------------------------------------
// Procedural textures.

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Bake a tileable height function (u, v in 0..1) into a normal map. */
function bakeNormal(size, heightFn, strength) {
  const h = new Float32Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = heightFn(i / size, j / size);
  const canvas = makeCanvas(size, size);
  const g = canvas.getContext('2d');
  const img = g.createImageData(size, size);
  const at = (i, j) => h[((j + size) % size) * size + ((i + size) % size)];
  const k = (strength * size) / 64;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let nx = -(at(i + 1, j) - at(i - 1, j)) * k;
      let ny = (at(i, j + 1) - at(i, j - 1)) * k;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const o = (j * size + i) * 4;
      img.data[o] = (nx * 0.5 + 0.5) * 255;
      img.data[o + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[o + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Round thread cross-section. */
const prof = (x) => Math.sqrt(Math.max(0, 1 - (2 * (x - Math.floor(x)) - 1) ** 2));

/** Plain weave, 16 x 16 threads per tile (WP2 spec 1.4). */
function plainWeave(u, v) {
  const px = u * 16;
  const py = v * 16;
  const i = Math.floor(px);
  const j = Math.floor(py);
  const warp = prof(px) * (0.6 + 0.4 * Math.sin(Math.PI * (py + i)));
  const weft = prof(py) * (0.6 + 0.4 * Math.sin(Math.PI * (px + j + 1)));
  return Math.max(warp, weft);
}

/** 2/1 twill, 16 x 16 threads per tile. */
function twillWeave(u, v) {
  const px = u * 16;
  const py = v * 16;
  const i = Math.floor(px);
  const j = Math.floor(py);
  const warpUp = (((i + j) % 3) + 3) % 3 < 2;
  return warpUp ? 0.25 + 0.75 * prof(px) * (0.7 + 0.3 * Math.sin(Math.PI * py / 2)) : 0.2 + 0.8 * prof(py);
}

/** Tileable sine-sum noise with integer frequencies. */
function periodicNoise(seed, terms, maxF, aniso = 1) {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const list = [];
  for (let k = 0; k < terms; k++) {
    const n = Math.round((rnd() * 2 - 1) * maxF);
    const m = Math.round((rnd() * 2 - 1) * maxF * aniso);
    list.push([n, m, rnd() * TAU, 1 / (1 + Math.hypot(n, m) * 0.15)]);
  }
  return (u, v) => {
    let h = 0;
    for (const [n, m, p, a] of list) h += a * Math.sin(TAU * (n * u + m * v) + p);
    return h * 0.25;
  };
}

/** Frayed end of the sash tails: opaque except loose threads in the last few centimetres. */
function fringeTexture() {
  const W = 128;
  const H = 512;
  const canvas = makeCanvas(W, H);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  const fringeRows = Math.round(H * 0.045);
  g.clearRect(0, H - fringeRows, W, fringeRows);
  g.fillStyle = '#fff';
  let s = 7;
  for (let x = 0; x < W; x += 3) {
    s = (s * 16807) % 2147483647;
    const len = fringeRows * (0.35 + 0.65 * (s / 2147483647));
    g.fillRect(x, H - fringeRows, 2, len);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Environment for metals, glass and gloss: an equirectangular sky over sand built from the
 * live sky colours, with a sun hotspot along the light direction (WP2 spec 1.4). Rebuilt
 * when the sun moves a few degrees or the sky colours change (see `refreshEnv`).
 * Row 0 is straight down (three's equirect convention).
 * @param {{ sky: THREE.Color, horizon: THREE.Color, ground: THREE.Color, sun: THREE.Vector3, sunColor: THREE.Color }} o
 */
function envTexture(o) {
  const W = 64;
  const H = 32;
  const tex = new THREE.DataTexture(new Uint8Array(W * H * 4), W, H);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.magFilter = THREE.LinearFilter;
  writeEnv(tex, o);
  return tex;
}

/** Fill the environment texture in place (no allocation). */
function writeEnv(tex, o) {
  const W = tex.image.width;
  const H = tex.image.height;
  const data = tex.image.data;
  const enc = (x) => Math.round(255 * Math.min(1, Math.max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)));
  const sl = Math.hypot(o.sun.x, o.sun.y, o.sun.z) || 1;
  for (let j = 0; j < H; j++) {
    const el = ((j + 0.5) / H - 0.5) * Math.PI;
    const cy = Math.sin(el);
    const ce = Math.cos(el);
    for (let i = 0; i < W; i++) {
      const az = ((i + 0.5) / W - 0.5) * TAU;
      const dx = ce * Math.cos(az);
      const dz = ce * Math.sin(az);
      let r, g, b;
      if (cy >= 0) {
        const t = Math.pow(cy, 0.45);
        r = lerp(o.horizon.r, o.sky.r, t);
        g = lerp(o.horizon.g, o.sky.g, t);
        b = lerp(o.horizon.b, o.sky.b, t);
      } else {
        const t = Math.min(1, -cy * 6);
        r = lerp(o.horizon.r, o.ground.r, t);
        g = lerp(o.horizon.g, o.ground.g, t);
        b = lerp(o.horizon.b, o.ground.b, t);
      }
      // Sun hotspot with a soft halo, tinted by the sun colour.
      const cs = (dx * o.sun.x + cy * o.sun.y + dz * o.sun.z) / sl;
      const spot = Math.pow(Math.max(0, cs), 400) * 6 + Math.pow(Math.max(0, cs), 24) * 0.5;
      const k = (j * W + i) * 4;
      data[k] = enc(r + o.sunColor.r * spot);
      data[k + 1] = enc(g + o.sunColor.g * spot);
      data[k + 2] = enc(b + o.sunColor.b * spot);
      data[k + 3] = 255;
    }
  }
  tex.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------
// Materials.

const GLSL_NOISE = /* glsl */ `
float cHash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
float cNoise( vec2 p ) {
	vec2 i = floor( p ); vec2 f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( cHash( i ), cHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( cHash( i + vec2( 0.0, 1.0 ) ), cHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
`;

const GLSL_CREASE = /* glsl */ `
float cCrease( vec3 p ) {
	return sin( p.x * 1.7 + 1.3 * sin( p.y * 2.1 + p.z ) ) * sin( p.y * 1.1 + p.z * 0.9 + 0.8 * sin( p.x * 2.3 ) );
}
`;

/**
 * The Caller's own sun shadow (self-shadowing at 2.5 mm texels) and baked ambient occlusion,
 * shared by every rider material. `uCShadowP`: x on/off, y texel (uv), z depth bias (0..1 of
 * the range), w 1 when the depth buffer is reversed.
 */
const GLSL_SELF = /* glsl */ `
uniform sampler2D uCShadowMap;
uniform mat4 uCShadowMat;
uniform vec4 uCShadowP;
uniform vec3 uCLightW;
uniform vec2 uCRange;
uniform vec3 uCBounce;
uniform vec3 uCSky;
varying vec3 vCWorld;
varying float vAO;
float gCSelf = 1.0;
float gCMain = 1.0;
float cShadowDepth( vec2 uv ) {
	float d = textureLod( uCShadowMap, uv, 0.0 ).r;
	return uCShadowP.w > 0.5 ? 1.0 - d : d;
}
vec3 gCSun = vec3( 0.0 );
// Twelve-tap Poisson disc, rotated per pixel (interleaved gradient noise), so the own
// shadow's edge is a soft dither instead of texel stair-steps.
const vec2 cDisc[ 12 ] = vec2[ 12 ](
	vec2( -0.326, -0.406 ), vec2( -0.840, -0.074 ), vec2( -0.696, 0.457 ), vec2( -0.203, 0.621 ),
	vec2( 0.962, -0.195 ), vec2( 0.473, -0.480 ), vec2( 0.519, 0.767 ), vec2( 0.185, -0.893 ),
	vec2( 0.507, 0.064 ), vec2( 0.896, 0.412 ), vec2( -0.322, -0.933 ), vec2( -0.792, -0.598 )
);
float cIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
// extra: additional depth bias in metres (0 for surfaces; more to see past a cloth's own
// thickness); ndl: cosine to the light (slope-scaled bias); radius: filter radius in texels.
float callerSelfAt( float extra, float ndl, float radius ) {
	if ( uCShadowP.x < 0.5 ) return 1.0;
	float slope = clamp( sqrt( max( 1.0 - ndl * ndl, 0.0 ) ) / max( abs( ndl ), 0.08 ), 0.0, 8.0 );
	vec3 p = vCWorld + uCLightW * ( 0.004 + 0.0018 * slope + extra );
	vec4 c = uCShadowMat * vec4( p, 1.0 );
	if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 ) return 1.0;
	float ref = ( dot( p, - uCLightW ) - uCRange.x ) * uCRange.y - uCShadowP.z;
	float ang = 6.2831853 * cIGN( gl_FragCoord.xy );
	mat2 rot = mat2( cos( ang ), sin( ang ), - sin( ang ), cos( ang ) );
	float t = uCShadowP.y * radius;
	float s = 0.0;
	for ( int i = 0; i < 12; i ++ ) s += step( ref, cShadowDepth( c.xy + rot * cDisc[ i ] * t ) );
	return s / 12.0;
}
float callerSelf( float ndl ) { return callerSelfAt( 0.0, ndl, 2.6 ); }
`;

/**
 * Add the rider terms to a built-in material: own self-shadow and baked AO for every
 * material, plus optional surface terms: thread slub (woven cloth), a macro crease bump from
 * rest-space noise, sand dust from `aDirt` (lower third of every garment), back-lit
 * translucency (thin cloth against a low sun) and, for the cloak, darned patches and worn
 * edges (WP2 spec 1.4; character direction "Quality bar").
 * @param {THREE.Material} mat
 * @param {object} shared uniforms shared by all rider materials
 * @param {{ key: string, slub?: number, crease?: number, dirt?: number, trans?: number, cloak?: boolean }} o
 */
function riderShader(mat, shared, o) {
  const slub = o.slub ?? 0;
  const crease = o.crease ?? 0;
  const dirt = o.dirt ?? 0;
  const trans = o.trans ?? 0;
  const lift = o.lift ?? 0;
  const surf = slub > 0 || crease > 0 || dirt > 0 || !!o.cloak || !!o.stubble;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared);
    const vs = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nattribute float aAO;\nvarying float vAO;\nvarying vec3 vCWorld;\n${surf ? 'attribute float aDirt;\nvarying float vDirt;\nvarying vec2 vMUv;\nvarying vec3 vRest;' : ''}${o.cloak ? '\nvarying vec2 vCU1;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n\tvAO = aAO;${surf ? '\n\tvDirt = aDirt;\n\tvMUv = uv;\n\tvRest = position;' : ''}${o.cloak ? '\n\tvCU1 = uv1;' : ''}`,
      )
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvCWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    sh.vertexShader = vs;
    // Thin cloth lets the sun through from behind (DoubleSide: the normal faces the viewer): a
    // warm lift of about a fifth of the direct light, tinted by the cloth, with the body
    // behind it as a soft darker core (a wide filter and a deep bias, plus a floor).
    const transGLSL =
      trans > 0
        ? `\n\t\t{\n\t\t\tfloat bk = max( 0.0, - dot( geometryNormal, directLight.direction ) );\n\t\t\tfloat occ = 0.35 + 0.65 * callerSelfAt( 0.05, bk, 14.0 );\n\t\t\treflectedLight.directDiffuse += ${trans.toFixed(3)} * RECIPROCAL_PI * gCSun * gCMain * occ * material.diffuseColor * vec3( 1.0, 0.92, 0.78 ) * pow( bk, 0.8 );\n\t\t}`
        : '';
    let lights = THREE.ShaderChunk.lights_fragment_begin.replace(
      'getDirectionalLightInfo( directionalLight, directLight );',
      'getDirectionalLightInfo( directionalLight, directLight );\n\t\tgCSun = directLight.color;\n\t\tgCSelf = callerSelf( dot( geometryNormal, directLight.direction ) );\n\t\tdirectLight.color *= gCSelf;',
    );
    if (lights.includes('directLight.color *= swSunShadow;')) {
      // Lighting package (world/shadows.js): the sun (light 0) reads its cascaded shadow into
      // `swSunShadow`; the stock getShadow line no longer exists for it. The translucency
      // term needs the shadowed sun inside the loop, so it hangs off that line.
      lights = lights.replace('directLight.color *= swSunShadow;', `directLight.color *= swSunShadow;\n\t\t\tgCMain = swSunShadow;${transGLSL}`);
      lights += '\n\tgCMain = swSunShadow;';
    } else {
      lights = lights.replace(
        /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \]([^\n]*?) : 1\.0;/,
        `gCMain = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]$1 : 1.0;\n\t\tdirectLight.color *= gCMain;${transGLSL}`,
      );
    }
    let fs = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${GLSL_SELF}${surf ? `varying float vDirt;\nvarying vec2 vMUv;\nvarying vec3 vRest;\n${GLSL_NOISE}${GLSL_CREASE}` : ''}${o.cloak ? '\nvarying vec2 vCU1;' : ''}`,
      )
      .replace('#include <lights_fragment_begin>', lights)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>\n\treflectedLight.indirectDiffuse *= vAO;\n\treflectedLight.indirectSpecular *= vAO * mix( 0.3, 1.0, gCSelf * gCMain );${
          lift > 0
            ? `\n\t{\n\t\t// Bounce from the sunlit sand and a soft sky rim: shaded leather and cloth stay\n\t\t// readable umber and charcoal instead of crushing to black.\n\t\tfloat rimC = 1.0 - clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );\n\t\tvec3 nW = inverseTransformDirection( normal, viewMatrix );\n\t\treflectedLight.indirectDiffuse += diffuseColor.rgb * ( uCBounce * ( 0.6 - 0.4 * nW.y ) * ${lift.toFixed(3)} + uCSky * pow( rimC, 2.5 ) * ${(lift * 0.9).toFixed(3)} ) * vAO;\n\t}`
            : ''
        }`,
      );
    if (surf) {
      let colour = '#include <color_fragment>\n\tfloat blotch = cNoise( vMUv * 9.0 ) * 0.6 + cNoise( vMUv * 23.0 ) * 0.4;';
      if (slub > 0) {
        colour += `
	// Thread slub, faded out where it would alias (moire at a distance).
	vec2 sa = vec2( vMUv.x * 40.0, vMUv.y * 285.0 );
	vec2 sb = vec2( vMUv.x * 285.0, vMUv.y * 40.0 );
	float fa = 1.0 - smoothstep( 0.3, 0.8, max( fwidth( sa.x ), fwidth( sa.y ) ) );
	float fb = 1.0 - smoothstep( 0.3, 0.8, max( fwidth( sb.x ), fwidth( sb.y ) ) );
	float slub = 1.0 + ${slub.toFixed(3)} * ( cNoise( sa ) - 0.5 ) * fa + ${(slub * 0.8).toFixed(3)} * ( cNoise( sb ) - 0.5 ) * fb;
	diffuseColor.rgb *= slub * ( 0.95 + 0.1 * blotch );`;
      }
      if (o.cloak) {
        colour += `
	{
		// Two darned repairs and sun-worn edges on the simulated cloak (grid coordinates).
		vec2 g = vCU1;
		float p1 = step( 0.6, g.x ) * step( g.x, 0.7 ) * step( 0.36, g.y ) * step( g.y, 0.5 );
		float p2 = step( 0.17, g.x ) * step( g.x, 0.245 ) * step( 0.6, g.y ) * step( g.y, 0.7 );
		float pt = max( p1, p2 );
		diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.86, 0.84, 0.8 ), pt );
		// Running stitch around each patch.
		vec2 e1 = min( abs( g - vec2( 0.6, 0.36 ) ), abs( g - vec2( 0.7, 0.5 ) ) );
		vec2 e2 = min( abs( g - vec2( 0.17, 0.6 ) ), abs( g - vec2( 0.245, 0.7 ) ) );
		float edge = pt * ( 1.0 - smoothstep( 0.0025, 0.005, min( min( e1.x, e1.y ), min( e2.x, e2.y ) ) ) );
		float dash = step( 0.5, fract( ( vMUv.x + vMUv.y ) * 90.0 ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.36, 0.3, 0.22 ), edge * dash * 0.8 );
		float worn = ( 1.0 - smoothstep( 0.0, 0.035, min( g.x, 1.0 - g.x ) ) ) * step( 0.001, g.y ) + smoothstep( 0.86, 0.95, g.y );
		diffuseColor.rgb *= 1.0 + 0.16 * worn * ( 0.6 + 0.8 * blotch );
	}`;
      }
      if (o.stubble) {
        // aDirt carries the stubble mask on skin: short dark hairs as a fine speckle, faded
        // out where it would alias.
        // Values above 1 mark the scalp under the hair cards (1 + coverage): dense dark roots
        // and a matte finish, so the head under the cards reads as hair, not a shell.
        colour += `
	float scalp = clamp( vDirt - 1.0, 0.0, 1.0 );
	float stub = vDirt < 1.0 ? vDirt : 0.0;
	vec3 sc = vRest * 1500.0;
	float sp = cHash( floor( sc.xy ) + floor( sc.z ) * vec2( 7.1, 3.3 ) );
	float fadeS = 1.0 - smoothstep( 0.4, 1.0, length( fwidth( sc ) ) );
	diffuseColor.rgb *= 1.0 - stub * ( 0.22 + 0.4 * step( 0.5, sp ) * fadeS );
	vec3 hc = vRest * vec3( 2600.0, 700.0, 2600.0 );
	float hs = cHash( floor( hc.xz ) + floor( hc.y ) * vec2( 3.7, 9.1 ) );
	float fadeH = 1.0 - smoothstep( 0.4, 1.0, length( fwidth( hc ) ) );
	diffuseColor.rgb *= 1.0 - scalp * ( 0.1 + 0.35 * step( 0.4, hs ) * fadeH );`;
      }
      if (dirt > 0) {
        colour += `
	// Dust: a soft, low-frequency mask (no hard-edged blotches).
	float dB = cNoise( vMUv * 4.0 + 7.3 ) * 0.65 + cNoise( vMUv * 11.0 ) * 0.35;
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.718, 0.604, 0.416 ) * 0.62, smoothstep( 0.0, 1.0, vDirt * ( 0.7 + 0.6 * dB ) ) * ${dirt.toFixed(3)} );`;
      }
      fs = fs.replace('#include <color_fragment>', colour);
      if (o.stubble) fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( roughnessFactor, 0.9, scalp );');
      if (crease > 0 || slub > 0) {
        fs = fs.replace(
          '#include <normal_fragment_maps>',
          // The weave fades out with distance (threads alias into moire beyond about 2 m).
          `${THREE.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * ( 1.0 - 0.85 * smoothstep( 1.2, 3.5, length( vViewPosition ) ) );')}
	{
		// Macro creases as a surface-gradient bump of a rest-space field (metres).
		float hC = ${(crease * 0.0025).toFixed(4)} * cCrease( vRest * 6.0 );
		vec3 dpx = dFdx( - vViewPosition );
		vec3 dpy = dFdy( - vViewPosition );
		vec3 r1 = cross( dpy, normal );
		vec3 r2 = cross( normal, dpx );
		float det = dot( dpx, r1 );
		if ( abs( det ) > 1e-12 ) {
			vec3 sg = ( dFdx( hC ) * r1 + dFdy( hC ) * r2 ) / det;
			normal = normalize( normal - sg );
		}
	}`,
        );
      }
    }
    fs = patchBodyShader(sh, fs, o, bodyTier());
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `caller-${o.key}-${bodyTier()}`;
  return mat;
}

/** Hair-card strands: alpha only (colour comes from vertex colours). v = 0 root, 1 tip. */
function hairTexture() {
  const W = 256;
  const H = 512;
  const canvas = makeCanvas(W, H);
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  let s = 12345;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  g.lineCap = 'round';
  // Many fine strands of varied length, clumped in a few locks, each tapering to a soft tip;
  // the card edges stay sparse so no card outline shows.
  const locks = [0.22, 0.4, 0.58, 0.77].map((c) => ({ c: c + (rnd() - 0.5) * 0.06, sway: (rnd() - 0.5) * 18 }));
  for (let k = 0; k < 230; k++) {
    const L = locks[k % locks.length];
    const spread = 0.13 * (0.4 + rnd());
    const x0 = W * Math.min(0.94, Math.max(0.06, L.c + (rnd() - 0.5) * spread * 2));
    const len = H * (0.45 + 0.55 * rnd());
    const wave = L.sway + (rnd() - 0.5) * 8;
    const w = 0.9 + rnd() * 1.4;
    const segs = 14;
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      g.globalAlpha = 0.85 * (1 - Math.pow(t1, 2.2) * 0.9);
      g.strokeStyle = '#fff';
      g.lineWidth = w * (1 - 0.7 * t1);
      g.beginPath();
      g.moveTo(x0 + wave * Math.sin(t0 * 2.6) * t0, t0 * len);
      g.lineTo(x0 + wave * Math.sin(t1 * 2.6) * t1, t1 * len);
      g.stroke();
    }
  }
  // A soft root zone in the middle of the card only, so cards read as a mass at the scalp.
  const grad = g.createLinearGradient(0, 0, 0, H * 0.22);
  grad.addColorStop(0, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.globalAlpha = 1;
  g.fillStyle = grad;
  g.fillRect(W * 0.25, 0, W * 0.5, H * 0.22);
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Frayed, uneven cloak hem: opaque cloth, a torn jagged edge and loose threads below it (v = 1 is the hem). */
function cloakFringeTexture() {
  const W = 1024;
  const H = 1024;
  const canvas = makeCanvas(W, H);
  const g = canvas.getContext('2d');
  const edge = (x) => {
    const u = x / W;
    return 0.935 + 0.022 * Math.sin(u * TAU * 3 + 1.1) + 0.012 * Math.sin(u * TAU * 11 + 0.4) + 0.008 * Math.sin(u * TAU * 29 + 2.0);
  };
  let s = 99;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  // Cloth down to a torn, uneven edge (a smooth antialiased path, not pixel columns).
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(W, 0);
  for (let x = W; x >= 0; x -= 4) g.lineTo(x, edge(x) * H);
  g.closePath();
  g.fill();
  // Loose threads below it: tapered strokes of varied length and lean.
  g.lineCap = 'round';
  g.strokeStyle = '#fff';
  for (let k = 0; k < 520; k++) {
    const x = rnd() * W;
    const e = edge(x) * H - 3;
    const len = (H - e) * (0.12 + 0.75 * rnd() * rnd());
    const lean = (rnd() - 0.5) * len * 0.5;
    const w = 1.2 + rnd() * 1.6;
    const segs = 5;
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      g.lineWidth = w * (1 - 0.65 * t1);
      g.globalAlpha = 1 - 0.5 * t1;
      g.beginPath();
      g.moveTo(x + lean * t0 * t0, e + len * t0);
      g.lineTo(x + lean * t1 * t1, e + len * t1);
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function createMaterials() {
  const weave = bakeNormal(256, plainWeave, 1.6);
  const twill = bakeNormal(256, twillWeave, 1.4);
  const cloakWeave = bakeNormal(256, twillWeave, 1.7);
  const leatherN = periodicNoise(11, 40, 14);
  const leather = bakeNormal(128, (u, v) => leatherN(u, v) + 0.4 * Math.abs(leatherN(v * 2 % 1, u)), 0.55);
  const grainN = periodicNoise(29, 30, 3, 10);
  const grain = bakeNormal(128, grainN, 0.6);
  const poreN = periodicNoise(41, 60, 22);
  const pores = bakeNormal(128, (u, v) => poreN(u, v) + 0.5 * poreN((u * 3) % 1, (v * 3) % 1), 0.35);
  // Thread pitch 3 mm on the undershirt and trousers, 4.4 mm on the cloak, 2.2 mm on the
  // sash; UVs are metres.
  weave.repeat.set(1 / 0.048, 1 / 0.048);
  twill.repeat.set(1 / 0.035, 1 / 0.035);
  cloakWeave.repeat.set(1 / 0.07, 1 / 0.07);
  leather.repeat.set(1 / 0.1, 1 / 0.1);
  grain.repeat.set(1 / 0.25, 1 / 0.25);
  pores.repeat.set(1 / 0.04, 1 / 0.04);
  const env = envTexture({
    sky: new THREE.Color(0.25, 0.42, 0.75),
    horizon: new THREE.Color(0.75, 0.68, 0.55),
    ground: new THREE.Color(0.35, 0.25, 0.15),
    sun: new THREE.Vector3(0.3, 0.6, 0.2),
    sunColor: new THREE.Color(1, 0.95, 0.85),
  });
  const fringe = fringeTexture();
  fringe.channel = 1;
  const cloakFringe = cloakFringeTexture();
  cloakFringe.channel = 1;
  const hairAlpha = hairTexture();

  const shared = {
    uCShadowMap: { value: null },
    uCShadowMat: { value: new THREE.Matrix4() },
    uCShadowP: { value: new THREE.Vector4(0, 1 / 1024, 0, 0) },
    uCLightW: { value: new THREE.Vector3(0, 1, 0) },
    uCRange: { value: new THREE.Vector2(0, 1) },
    /** Light bounced from the sunlit ground, and the sky colour (ambient lift and rim). */
    uCBounce: { value: new THREE.Color(0.3, 0.25, 0.2) },
    uCSky: { value: new THREE.Color(0.3, 0.38, 0.5) },
  };

  // Woven cloth: undershirt, trousers, belt, cowl and face wrap, ankle strips. Matte.
  const cloth = new THREE.MeshPhysicalMaterial({
    name: 'caller-cloth',
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
    sheen: 0.25,
    sheenRoughness: 0.85,
    sheenColor: new THREE.Color(0x8a8076),
    normalMap: weave,
    normalScale: new THREE.Vector2(0.4, 0.4),
    side: THREE.DoubleSide,
  });
  riderShader(cloth, shared, { key: 'cloth', slub: 0.06, crease: 1, dirt: 0.6, lift: 0.55 });

  // The cloak: light, sun-faded wool twill, frayed hem, translucent against a low sun.
  const cloak = new THREE.MeshPhysicalMaterial({
    name: 'caller-cloak',
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0,
    sheen: 0.45,
    sheenRoughness: 0.75,
    sheenColor: new THREE.Color(0xc4a57c),
    normalMap: cloakWeave,
    normalScale: new THREE.Vector2(0.5, 0.5),
    side: THREE.DoubleSide,
    alphaMap: cloakFringe,
    alphaTest: 0.5,
  });
  riderShader(cloak, shared, { key: 'cloak', slub: 0.09, crease: 1.6, dirt: 0.65, trans: 0.22, cloak: true, lift: 0.3 });

  const makeSash = (tail) => {
    const m = new THREE.MeshPhysicalMaterial({
      name: tail ? 'caller-sash-tail' : 'caller-sash',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.74,
      sheen: 0.25,
      sheenRoughness: 0.65,
      sheenColor: new THREE.Color(0x9a2e31),
      normalMap: twill,
      normalScale: new THREE.Vector2(0.55, 0.55),
      side: THREE.DoubleSide,
      alphaMap: tail ? fringe : null,
      alphaTest: tail ? 0.5 : 0,
    });
    riderShader(m, shared, { key: tail ? 'sash-tail' : 'sash', slub: 0.05, crease: 0.8, dirt: 0.35, trans: tail ? 0.2 : 0, lift: 0.3 });
    return m;
  };

  const skin = riderShader(
    new THREE.MeshPhysicalMaterial({
      name: 'caller-skin',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.6,
      sheen: 0.1,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0xb89a8a),
      normalMap: pores,
      normalScale: new THREE.Vector2(0.12, 0.12),
      envMap: env,
      envMapIntensity: 0.25,
    }),
    shared,
    { key: 'skin', stubble: true },
  );

  // Hair cards: alpha-tested strands, normals from the scalp so the mass shades as a volume.
  const hair = riderShader(
    new THREE.MeshPhysicalMaterial({
      name: 'caller-hair',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.72,
      sheen: 0.3,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0x6b5442),
      alphaMap: hairAlpha,
      alphaTest: 0.38,
      alphaToCoverage: true,
      side: THREE.DoubleSide,
      envMap: env,
      envMapIntensity: 0.12,
    }),
    shared,
    { key: 'hair', lift: 0.25 },
  );

  const brass = riderShader(
    new THREE.MeshStandardMaterial({
      name: 'caller-brass',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.42,
      metalness: 1,
      envMap: env,
      envMapIntensity: 1,
    }),
    shared,
    { key: 'brass' },
  );

  const lens = riderShader(
    new THREE.MeshPhysicalMaterial({
      name: 'caller-lens',
      color: 0x120a04,
      roughness: 0.06,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      envMap: env,
      envMapIntensity: 1,
    }),
    shared,
    { key: 'lens' },
  );

  // Oiled leather: soft broad highlights (a rough clearcoat over a satin base), creases,
  // dust on the lower third.
  const leatherM = riderShader(
    new THREE.MeshPhysicalMaterial({
      name: 'caller-leather',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.62,
      clearcoat: 0.16,
      clearcoatRoughness: 0.55,
      normalMap: leather,
      normalScale: new THREE.Vector2(0.3, 0.3),
      envMap: env,
      envMapIntensity: 0.35,
    }),
    shared,
    { key: 'leather', crease: 0.7, dirt: 0.55, lift: 0.7 },
  );

  const bone = riderShader(
    new THREE.MeshStandardMaterial({
      name: 'caller-bone',
      color: 0xffffff,
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.38,
      normalMap: grain,
      normalScale: new THREE.Vector2(0.25, 0.25),
      envMap: env,
      envMapIntensity: 0.35,
    }),
    shared,
    { key: 'bone' },
  );

  // Eyes: moist and glossy (a clear coat over the iris and sclera), never emissive.
  const eye = riderShader(
    new THREE.MeshPhysicalMaterial({
      name: 'caller-eye',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.45,
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      envMap: env,
      envMapIntensity: 0.6,
    }),
    shared,
    { key: 'eye' },
  );

  // Cord, braided strap, tether line and laces.
  const rope = riderShader(
    new THREE.MeshStandardMaterial({ name: 'caller-rope', color: 0xffffff, vertexColors: true, roughness: 0.9 }),
    shared,
    { key: 'rope' },
  );

  return {
    cloth,
    cowl: cloth,
    hood: cloth,
    cloak,
    sash: makeSash(false),
    sashTail: makeSash(true),
    skin,
    eye,
    hair,
    brass,
    lens,
    leather: leatherM,
    bone,
    rope,
    shared,
    env,
    textures: [weave, twill, cloakWeave, leather, grain, pores, fringe, cloakFringe, hairAlpha],
    /** Materials that reflect the environment. */
    envLit: [skin, eye, hair, brass, lens, leatherM, bone],
  };
}


// ---------------------------------------------------------------------------------------
// Geometry helpers. Every builder returns an indexed BufferGeometry in rig rest space with
// position, normal and uv (metres where the surface is cloth).

const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _b = new THREE.Vector3();

/** Radius of an ellipse with half-axes rn (along the frame normal) and rb (binormal). */
function ellR(a, rn, rb) {
  const c = Math.cos(a) / rn;
  const s = Math.sin(a) / rb;
  return 1 / Math.sqrt(c * c + s * s);
}

/**
 * Sweep a variable cross-section along a path with parallel-transported frames.
 * @param {{ rings: number, radial: number, path: (t: number, out: THREE.Vector3) => THREE.Vector3,
 *   radius: (t: number, a: number) => number, normal?: THREE.Vector3,
 *   capStart?: boolean, capEnd?: boolean, a0?: number, a1?: number,
 *   tAt?: (u: number) => number }} s  tAt remaps ring spacing along the path (0..1 to 0..1)
 */
function sweep(s) {
  const rings = s.rings;
  const radial = s.radial;
  const a0 = s.a0 ?? 0;
  const a1 = s.a1 ?? TAU;
  const closed = Math.abs(a1 - a0 - TAU) < 1e-6;
  const cols = radial + 1;
  const centres = [];
  for (let i = 0; i < rings; i++) centres.push(s.path(s.tAt ? s.tAt(i / (rings - 1)) : i / (rings - 1), new THREE.Vector3()));
  const T = [];
  for (let i = 0; i < rings; i++) {
    // A closed path (loop) wraps its tangents; its last ring repeats the first.
    const p0 = s.loop ? centres[i === 0 ? rings - 2 : i - 1] : centres[Math.max(0, i - 1)];
    const p1 = s.loop ? centres[i === rings - 1 ? 1 : i + 1] : centres[Math.min(rings - 1, i + 1)];
    T.push(new THREE.Vector3().subVectors(p1, p0).normalize());
  }
  const N = [];
  let n = (s.normal ? s.normal.clone() : new THREE.Vector3(0, 0, -1)).addScaledVector(T[0], -(s.normal ?? new THREE.Vector3(0, 0, -1)).dot(T[0]));
  if (n.lengthSq() < 1e-8) n.set(1, 0, 0).addScaledVector(T[0], -T[0].x);
  n.normalize();
  N.push(n.clone());
  for (let i = 1; i < rings; i++) {
    n = N[i - 1].clone().addScaledVector(T[i], -N[i - 1].dot(T[i]));
    if (n.lengthSq() < 1e-8) n = N[i - 1].clone();
    N.push(n.normalize());
  }
  const pos = [];
  const uv = [];
  let along = 0;
  for (let i = 0; i < rings; i++) {
    if (i > 0) along += centres[i].distanceTo(centres[i - 1]);
    const t = s.tAt ? s.tAt(i / (rings - 1)) : i / (rings - 1);
    _b.crossVectors(T[i], N[i]).normalize();
    let around = 0;
    let px = 0, py = 0, pz = 0;
    for (let j = 0; j < cols; j++) {
      const a = a0 + ((a1 - a0) * j) / radial;
      const r = s.radius(t, a);
      const x = centres[i].x + (N[i].x * Math.cos(a) + _b.x * Math.sin(a)) * r;
      const y = centres[i].y + (N[i].y * Math.cos(a) + _b.y * Math.sin(a)) * r;
      const z = centres[i].z + (N[i].z * Math.cos(a) + _b.z * Math.sin(a)) * r;
      if (j > 0) around += Math.hypot(x - px, y - py, z - pz);
      px = x; py = y; pz = z;
      pos.push(x, y, z);
      uv.push(around, along);
    }
  }
  const idx = [];
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j;
      idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  const capFan = (ring, flip) => {
    const base = pos.length / 3;
    const c = centres[ring];
    pos.push(c.x, c.y, c.z);
    uv.push(0, 0);
    for (let j = 0; j < cols; j++) {
      const k = (ring * cols + j) * 3;
      pos.push(pos[k], pos[k + 1], pos[k + 2]);
      uv.push(0, 0);
    }
    for (let j = 0; j < radial; j++) {
      if (flip) idx.push(base, base + 2 + j, base + 1 + j);
      else idx.push(base, base + 1 + j, base + 2 + j);
    }
  };
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Orient outward: test a vertex of the middle ring against its centre.
  const mid = Math.floor(rings / 2);
  const nrm = geo.attributes.normal;
  const k = mid * cols + Math.floor(radial / 3);
  _c.fromBufferAttribute(geo.attributes.position, k).sub(centres[mid]);
  _n.fromBufferAttribute(nrm, k);
  const flip = _c.dot(_n) < 0;
  if (flip) {
    for (let q = 0; q < idx.length; q += 3) {
      const tmp = idx[q + 1];
      idx[q + 1] = idx[q + 2];
      idx[q + 2] = tmp;
    }
  }
  if (s.capStart) capFan(0, !flip);
  if (s.capEnd) capFan(rings - 1, flip);
  geo.setIndex(idx);
  geo.computeVertexNormals();
  if (s.loop) {
    const na = geo.attributes.normal.array;
    const last = (rings - 1) * cols * 3;
    for (let k = 0; k < cols * 3; k++) {
      const m = (na[k] + na[last + k]) * 0.5;
      na[k] = m;
      na[last + k] = m;
    }
  }
  if (closed) {
    const na = geo.attributes.normal.array;
    for (let i = 0; i < rings; i++) {
      const p = (i * cols) * 3;
      const q = (i * cols + radial) * 3;
      for (let c = 0; c < 3; c++) {
        const m = (na[p + c] + na[q + c]) * 0.5;
        na[p + c] = m;
        na[q + c] = m;
      }
    }
  }
  return geo;
}

/** A straight vertical path from y0 to y1 at (x, z). */
const vline = (x, y0, y1, z = 0) => (t, out) => out.set(x, y0 + (y1 - y0) * t, z);

/** Catmull-Rom path through points. */
const curvePath = (points) => {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
  return (t, out) => out.copy(curve.getPointAt(t));
};

/**
 * A deformed ellipsoid: `disp(dir, out)` may move the unit-direction point (radii applied
 * after) and returns a displacement along the direction in metres. Seams are welded.
 */
function blob(cx, cy, cz, rx, ry, rz, ws, hs, disp) {
  const g = new THREE.SphereGeometry(1, ws, hs);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const geo = mergeVertices(g);
  g.dispose();
  const p = geo.attributes.position;
  const d = new THREE.Vector3();
  // Spherical UVs in metres, seam at the back (+z).
  const uv = new Float32Array(p.count * 2);
  const rm = (rx + rz) * 0.5;
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i);
    uv[i * 2] = Math.atan2(d.x, -d.z) * rm;
    uv[i * 2 + 1] = Math.asin(clamp(d.y, -1, 1)) * ry;
    const off = disp ? disp(d) : 0;
    const len = Math.hypot(d.x * rx, d.y * ry, d.z * rz);
    const s = 1 + off / Math.max(1e-6, len);
    p.setXYZ(i, cx + d.x * rx * s, cy + d.y * ry * s, cz + d.z * rz * s);
  }
  geo.computeVertexNormals();
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

/** Torus ring around an axis, in rig space. */
function ring(cx, cy, cz, R, r, axis, ts = 24, rs = 8, scaleX = 1, scaleZ = 1) {
  const g = new THREE.TorusGeometry(R, r, rs, ts);
  const m = new THREE.Matrix4();
  if (axis === 'y') m.makeRotationX(Math.PI / 2);
  else if (axis === 'x') m.makeRotationY(Math.PI / 2);
  g.applyMatrix4(m);
  g.scale(scaleX, 1, scaleZ);
  g.translate(cx, cy, cz);
  return g;
}

// ---------------------------------------------------------------------------------------
// Part accumulation: parts are merged per material into one SkinnedMesh each.

const W = { i: [0, 0, 0, 0], w: [1, 0, 0, 0] };
function setW(a, wa, b = 0, wb = 0, c = 0, wc = 0) {
  W.i[0] = a; W.w[0] = wa;
  W.i[1] = b; W.w[1] = wb;
  W.i[2] = c; W.w[2] = wc;
  W.i[3] = 0; W.w[3] = 0;
}
/** Blend between two bones by t (0 -> a, 1 -> b). */
function blendW(a, b, t) {
  const k = smoothstep(0, 1, t);
  setW(a, 1 - k, b, k);
}

function createPartSet() {
  const P = [];
  const N = [];
  const UV = [];
  const C = [];
  const D = [];
  const SI = [];
  const SW = [];
  const I = [];
  /** Per-vertex occlusion multiplier from the part (negative: excluded from the AO bake). */
  const AOX = [];
  /** 1 where the AO bake takes the brighter of the two sides (loose single-layer cloth). */
  const TS = [];
  const col = new THREE.Color();
  return {
    P,
    N,
    I,
    AOX,
    TS,
    /** Baked ambient occlusion per vertex, filled by `bakeAO` before `build`. */
    ao: null,
    /**
     * @param {THREE.BufferGeometry} geo
     * @param {{ color: THREE.Color | ((x: number, y: number, z: number, out: THREE.Color, i: number) => void),
     *   dirt?: number | ((x: number, y: number, z: number) => number),
     *   skin: number | ((x: number, y: number, z: number, i: number) => void) }} o
     */
    add(geo, o) {
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const p = geo.attributes.position;
      const n = geo.attributes.normal;
      const uv = geo.attributes.uv;
      const base = P.length / 3;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        P.push(x, y, z);
        N.push(n.getX(i), n.getY(i), n.getZ(i));
        UV.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
        if (typeof o.color === 'function') o.color(x, y, z, col, i);
        else col.copy(o.color);
        C.push(col.r, col.g, col.b);
        D.push(typeof o.dirt === 'function' ? o.dirt(x, y, z) : (o.dirt ?? 0));
        AOX.push((typeof o.ao === 'function' ? o.ao(x, y, z) : (o.ao ?? 1)) * (o.noAO ? -1 : 1));
        TS.push(o.twoSided ? 1 : 0);
        if (typeof o.skin === 'number') setW(o.skin, 1);
        else o.skin(x, y, z, i);
        const sum = W.w[0] + W.w[1] + W.w[2] + W.w[3] || 1;
        for (let k = 0; k < 4; k++) {
          SI.push(W.i[k]);
          SW.push(W.w[k] / sum);
        }
      }
      if (geo.index) for (const v of geo.index.array) I.push(base + v);
      else for (let i = 0; i < p.count; i++) I.push(base + i);
      geo.dispose();
    },
    /** @param {THREE.Material} material @param {THREE.Skeleton} skeleton */
    build(material, skeleton, withUv1 = false) {
      if (!P.length) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      g.setAttribute('aDirt', new THREE.Float32BufferAttribute(D, 1));
      // Grid coordinates for materials that alpha-test on uv1 (the cloak): rigid parts are opaque.
      if (withUv1) g.setAttribute('uv1', new THREE.Float32BufferAttribute(new Float32Array((P.length / 3) * 2).fill(0), 2));
      const ao = new Float32Array(AOX.length);
      for (let i = 0; i < ao.length; i++) ao[i] = Math.abs(AOX[i]) * (this.ao ? this.ao[i] : 1);
      g.setAttribute('aAO', new THREE.Float32BufferAttribute(ao, 1));
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
      g.setIndex(I);
      const mesh = new THREE.SkinnedMesh(g, material);
      // The sun shadow map only gets the Caller while riding; on foot its own map does it.
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.bind(skeleton, new THREE.Matrix4());
      return mesh;
    },
  };
}

/**
 * Bake per-vertex ambient occlusion for every part set (rest pose) into `set.ao`.
 * Occluders (parts not flagged `noAO`, plus `extra` points) are rasterised into a 2 cm voxel
 * grid; each vertex then marches 14 cosine-distributed rays over its hemisphere for up to
 * 0.28 m, with the ground plane at y = 0. Distance-weighted, so close contact (under the
 * capelet, armpits, between the legs, straps on cloth, behind the pack) reads darkest.
 * @param {ReturnType<typeof createPartSet>[]} sets
 * @param {THREE.Vector3[]} extra additional occluder points (the simulated hem's rest shell)
 */
function bakeAO(sets, extra, occluders = []) {
  const C = 0.02;
  const X0 = -0.62;
  const Y0 = -0.1;
  const Z0 = -0.62;
  const NX = 62;
  const NY = 102;
  const NZ = 66;
  const occ = new Uint8Array(NX * NY * NZ);
  const cell = (x, y, z) => {
    const i = Math.floor((x - X0) / C);
    const j = Math.floor((y - Y0) / C);
    const k = Math.floor((z - Z0) / C);
    if (i < 0 || j < 0 || k < 0 || i >= NX || j >= NY || k >= NZ) return -1;
    return (j * NZ + k) * NX + i;
  };
  const mark = (x, y, z) => {
    const c = cell(x, y, z);
    if (c >= 0) occ[c] = 1;
  };
  for (const set of [...sets, ...occluders]) {
    const { P, I, AOX } = set;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t];
      const b = I[t + 1];
      const d = I[t + 2];
      if (AOX[a] < 0) continue;
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
      const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
      const vx = P[d * 3] - ax, vy = P[d * 3 + 1] - ay, vz = P[d * 3 + 2] - az;
      const len = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(ux - vx, uy - vy, uz - vz));
      const n = Math.max(1, Math.ceil(len / (C * 0.5)));
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n - i; j++) {
          const s = i / n;
          const r = j / n;
          mark(ax + ux * s + vx * r, ay + uy * s + vy * r, az + uz * s + vz * r);
        }
      }
    }
  }
  for (const p of extra) mark(p.x, p.y, p.z);

  // Cosine-weighted hemisphere directions (z up), golden-angle spiral.
  const RAYS = 14;
  const dirs = [];
  for (let i = 0; i < RAYS; i++) {
    const r = Math.sqrt((i + 0.5) / RAYS);
    const ph = i * 2.39996;
    dirs.push([r * Math.cos(ph), r * Math.sin(ph), Math.sqrt(1 - r * r)]);
  }
  const MAXD = 0.28;
  const STEP = 0.014;
  const t1 = new THREE.Vector3();
  const t2 = new THREE.Vector3();
  const nn = new THREE.Vector3();
  for (const set of sets) {
    const { P, N, TS, I } = set;
    const count = P.length / 3;
    const ao = new Float32Array(count);
    const occlusion = (v, sign) => {
      nn.set(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]).normalize().multiplyScalar(sign);
      if (Math.abs(nn.y) < 0.9) t1.set(0, 1, 0);
      else t1.set(1, 0, 0);
      t1.addScaledVector(nn, -t1.dot(nn)).normalize();
      t2.crossVectors(nn, t1);
      const px = P[v * 3] + nn.x * C * 1.6;
      const py = P[v * 3 + 1] + nn.y * C * 1.6;
      const pz = P[v * 3 + 2] + nn.z * C * 1.6;
      let sum = 0;
      for (const [dx, dy, dz] of dirs) {
        const rx = t1.x * dx + t2.x * dy + nn.x * dz;
        const ry = t1.y * dx + t2.y * dy + nn.y * dz;
        const rz = t1.z * dx + t2.z * dy + nn.z * dz;
        for (let d = STEP; d <= MAXD; d += STEP) {
          const y = py + ry * d;
          const c = y < 0 ? -2 : cell(px + rx * d, y, pz + rz * d);
          if (c === -2 || (c >= 0 && occ[c])) {
            const w = 1 - d / MAXD;
            sum += 0.35 + 0.65 * w;
            break;
          }
        }
      }
      return sum / RAYS;
    };
    for (let v = 0; v < count; v++) {
      let o = occlusion(v, 1);
      if (TS[v]) o = Math.min(o, occlusion(v, -1));
      ao[v] = clamp(1 - 0.9 * o, 0.15, 1);
    }
    // Two smoothing passes over mesh neighbours remove voxel noise.
    const acc = new Float32Array(count);
    const cnt = new Float32Array(count);
    for (let pass = 0; pass < 2; pass++) {
      acc.set(ao);
      cnt.fill(1);
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], d = I[t + 2];
        acc[a] += ao[b] + ao[d]; cnt[a] += 2;
        acc[b] += ao[a] + ao[d]; cnt[b] += 2;
        acc[d] += ao[a] + ao[b]; cnt[d] += 2;
      }
      for (let v = 0; v < count; v++) ao[v] = acc[v] / cnt[v];
    }
    set.ao = ao;
  }
}

/**
 * Rings of the horn's strap, from the mouthpiece to the bell, and those with a bone of their own:
 * from the left shoulder down to the bell. The rest lies under the cloak and on the chest.
 */
const STRAP_RINGS = 100;
const STRAP_BONES = [60, 64, 67, 70, 72, 74, 76, 78, 80, 84, 88, 92, 96, 99];
/** The bone horn: a 0.5 m tube swept along a 100 degree arc. */
const HORN = { length: 0.5, arc: (100 * Math.PI) / 180 };
HORN.radius = HORN.length / HORN.arc;

/**
 * Point on the horn's centre line in horn space: mouthpiece at the origin heading +X,
 * curving toward +Y.
 * @param {number} t 0 (mouthpiece) .. 1 (bell)
 * @param {THREE.Vector3} out
 */
function hornPoint(t, out) {
  const a = t * HORN.arc;
  return out.set(HORN.radius * Math.sin(a), HORN.radius * (1 - Math.cos(a)), 0);
}

/**
 * Frame that lays a circular arc (local: starts at the origin heading +X, bends toward +Y,
 * chord to `chordLocal`) through world points: start `p0`, end direction toward `p1`, and
 * bulging toward `pm`. Pure.
 * @param {{x:number,y:number,z:number}} p0 @param {{x:number,y:number,z:number}} pm
 * @param {{x:number,y:number,z:number}} p1 @param {{x:number,y:number,z:number}} chordLocal
 * @param {number[]} [out] 16 numbers, column-major (THREE.Matrix4 elements)
 */
export function arcFrame(p0, pm, p1, chordLocal, out = new Array(16)) {
  const norm = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // World: chord, in-plane bulge, plane normal.
  const E1 = norm([p1.x - p0.x, p1.y - p0.y, p1.z - p0.z]);
  const D = [pm.x - p0.x, pm.y - p0.y, pm.z - p0.z];
  const E3 = norm(cross(E1, D));
  const E2 = cross(E3, E1);
  // Local: chord, in-plane perpendicular; the arc bulges along -e2 (away from its centre).
  const e1 = norm([chordLocal.x, chordLocal.y, 0]);
  const e2 = [-e1[1], e1[0], 0];
  const e3 = [0, 0, 1];
  // Map e1 -> E1, e2 -> -E2, e3 -> -E3 (keeps the bulge toward pm and the frame right-handed).
  const W = [E1, [-E2[0], -E2[1], -E2[2]], [-E3[0], -E3[1], -E3[2]]];
  const L = [e1, e2, e3];
  // M = W * L^T: column j of M is sum_k W_k * L_k[j].
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) out[j * 4 + i] = W[0][i] * L[0][j] + W[1][i] * L[1][j] + W[2][i] * L[2][j];
    out[j * 4 + 3] = 0;
  }
  out[12] = p0.x;
  out[13] = p0.y;
  out[14] = p0.z;
  out[15] = 1;
  return out;
}

/**
 * What the Caller wears over the head and face: the storm cowl with the face wrap (storm
 * above 0.3, or the preview flag), and the goggles over the eyes (riding, mounting, storm).
 * @param {string} mode game or preview mode
 * @param {number} storm 0..1
 * @param {null | { wear?: boolean, storm?: boolean, goggles?: boolean }} [preview]
 * @param {{ cowl: boolean, goggles: boolean }} [out]
 */
export function wearState(mode, storm, preview, out = { cowl: false, goggles: false }) {
  const riding = mode === 'riding' || mode === 'ride' || mode === 'mounting' || mode === 'mount';
  out.cowl = (storm ?? 0) > 0.3 || !!preview?.storm || !!preview?.wear;
  out.goggles = riding || out.cowl || !!preview?.goggles;
  return out;
}

/** Linear colour from an sRGB hex. */
const hex = (h) => new THREE.Color(h);

// Dark umber and charcoal body, ochre-brown cloak, crimson sash, brass and bone, teal thread.
// Nothing pure black or white.
const COLORS = {
  jerkin: hex(0x3a332d),
  jerkinSide: hex(0x302924),
  jerkinEdge: hex(0x564a3e),
  shirt: hex(0x34302c),
  trousers: hex(0x3b3630),
  patch: hex(0x2f2b27),
  belt: hex(0x3d342b),
  beltStripe: hex(0x5e4d3a),
  bracer: hex(0x3e322a),
  glove: hex(0x4a3b30),
  boot: hex(0x3d3128),
  sole: hex(0x2a211b),
  bootWrap: hex(0x6a5d4c),
  cloak: hex(0x8a6f4f),
  cloakFold: hex(0x6b563e),
  cloakSun: hex(0x9e8664),
  cloakLining: hex(0x6e5a42),
  teal: hex(0x2c8a84),
  thread: hex(0x9a8a6c),
  cowl: hex(0x56625d),
  wrap: hex(0x5e6963),
  hair: hex(0x2c221c),
  hairTip: hex(0x4a3a2d),
  sash: hex(0x8e1b1f),
  sashLit: hex(0xb3262b),
  sashShadow: hex(0x5a0f14),
  brass: hex(0x9a7a3a),
  tarnish: hex(0x54492c),
  leather: hex(0x4a3a2e),
  bone: hex(0xc4b597),
  boneTip: hex(0x6b5a3e),
  rope: hex(0x9c8761),
  braidA: hex(0x5e4832),
  braidB: hex(0x8c7452),
  skin: hex(0x8d6a54),
  skinRuddy: hex(0x98634f),
  stubble: hex(0x4a3a30),
  brow: hex(0x2c2119),
  lip: hex(0x744a3e),
  sclera: hex(0xc9bdaa),
  iris: hex(0x3e2c1f),
  pupil: hex(0x0c0907),
  nail: hex(0xb8907c),
  sandDust: hex(0xb79a6a),
};

// ---------------------------------------------------------------------------------------
// The Caller's own sun shadow. The foundation's sun shadow map has 10 to 20 cm texels, far
// too coarse for a person, so on foot the Caller renders itself from the light direction
// into a 1024 squared depth target over a 2.6 m box (2.5 mm texels). Its materials sample it
// for self-shadowing (pack on the back, hood on the face, arms on the robe) and a ground
// decal projects it onto the terrain as a crisp, long shadow joined to the boots.

const SELF = { size: 1024, half: 1.3, dist: 3.6, near: 0.3, far: 7.5 };

/** Shared GLSL for sampling the Caller's shadow map (uniform names as in `GLSL_SELF`). */
const GLSL_SELF_SAMPLE = /* glsl */ `
float cShadowDepth( vec2 uv ) {
	float d = textureLod( uCShadowMap, uv, 0.0 ).r;
	return uCShadowP.w > 0.5 ? 1.0 - d : d;
}
`;

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {Record<string, { value: any }>} shared uniforms shared by the rider materials
 */
function createSelfShadow(ctx, shared) {
  const renderer = ctx.renderer;
  const reversed = !!renderer?.state?.buffers?.depth?.getReversed?.();
  const depthTexture = new THREE.DepthTexture(SELF.size, SELF.size, THREE.FloatType);
  depthTexture.minFilter = THREE.NearestFilter;
  depthTexture.magFilter = THREE.NearestFilter;
  const rt = new THREE.WebGLRenderTarget(SELF.size, SELF.size, { depthTexture, depthBuffer: true, generateMipmaps: false });
  const cam = new THREE.OrthographicCamera(-SELF.half, SELF.half, SELF.half, -SELF.half, SELF.near, SELF.far);
  cam.matrixAutoUpdate = true;
  const depthMat = new THREE.MeshBasicMaterial({ name: 'caller-shadow-depth', colorWrite: false, side: THREE.DoubleSide });
  const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  const L = new THREE.Vector3();
  const swap = [];
  const viewProj = new THREE.Matrix4();
  const shiftM = new THREE.Matrix4();
  let rangeX = 0;
  shared.uCShadowMap.value = depthTexture;
  shared.uCShadowP.value.set(0, 1 / SELF.size, 0.004 / (SELF.far - SELF.near), reversed ? 1 : 0);
  return {
    get enabled() {
      return shared.uCShadowP.value.x > 0.5;
    },
    set enabled(on) {
      shared.uCShadowP.value.x = on ? 1 : 0;
    },
    /**
     * Render `root` (only) from the light into the depth target.
     * @param {THREE.Object3D} root
     * @param {THREE.Mesh[]} meshes every mesh under root (materials are swapped for the pass)
     * @param {THREE.Vector3} centre world
     * @param {THREE.Vector3} lightDir world, toward the light
     */
    render(root, meshes, centre, lightDir, layer = 0) {
      if (!renderer) return;
      cam.layers.set(layer);
      L.copy(lightDir).normalize();
      cam.position.copy(centre).addScaledVector(L, SELF.dist);
      cam.up.set(0, 1, 0);
      if (Math.abs(L.y) > 0.98) cam.up.set(0, 0, 1);
      cam.lookAt(centre);
      cam.updateMatrixWorld(true);
      shared.uCShadowMat.value.multiplyMatrices(bias, cam.projectionMatrix).multiply(cam.matrixWorldInverse);
      viewProj.copy(shared.uCShadowMat.value);
      shared.uCLightW.value.copy(L);
      rangeX = SELF.near - cam.position.dot(L);
      shared.uCRange.value.set(rangeX, 1 / (SELF.far - SELF.near));
      for (let i = 0; i < meshes.length; i++) {
        swap[i] = meshes[i].material;
        // Alpha-tested parts (hair cards, the cloak's frayed hem) keep their cut-outs.
        meshes[i].material = meshes[i].userData.depthMat ?? depthMat;
      }
      const prev = renderer.getRenderTarget();
      const autoClear = renderer.autoClear;
      renderer.autoClear = true;
      renderer.setRenderTarget(rt);
      renderer.render(root, cam);
      renderer.setRenderTarget(prev);
      renderer.autoClear = autoClear;
      for (let i = 0; i < meshes.length; i++) meshes[i].material = swap[i];
    },
    /**
     * Reuse the last map for a body that has since moved by `delta` (world): the lookups are
     * translated with it, so the shadow stays joined to the boots without a new pass.
     * @param {THREE.Vector3} delta
     */
    shift(delta) {
      shiftM.makeTranslation(-delta.x, -delta.y, -delta.z);
      shared.uCShadowMat.value.multiplyMatrices(viewProj, shiftM);
      shared.uCRange.value.x = rangeX - delta.dot(L);
    },
    dispose() {
      rt.dispose();
      depthTexture.dispose();
      depthMat.dispose();
    },
  };
}

/** Grid of the ground decal: columns across the shadow, rows along it. */
const GROUND = { cols: 9, rows: 33, side: 1.05, back: 0.9, maxLen: 13 };

/**
 * Ground decal under the Caller: contact occlusion under the boots and body, plus the
 * Caller's projected sun shadow with a penumbra that widens with distance from the caster
 * (sharp at the boots, soft at the head's end). A terrain-hugging grid laid along the sun's
 * azimuth, multiplied over the lit sand: shadowed sand keeps only its sky light, so the
 * shadow is as dark and as blue as the terrain's own.
 * @param {Record<string, { value: any }>} shared
 */
function createGroundShadow(shared) {
  const { cols, rows } = GROUND;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(cols * rows * 3);
  const nrm = new Float32Array(cols * rows * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3).setUsage(THREE.DynamicDrawUsage));
  const idx = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  }
  geo.setIndex(idx);
  const uniforms = {
    uCShadowMap: shared.uCShadowMap,
    uCShadowMat: shared.uCShadowMat,
    uCShadowP: shared.uCShadowP,
    uCLightW: shared.uCLightW,
    uCRange: shared.uCRange,
    uSunC: { value: new THREE.Color(1, 1, 1) },
    uSkyC: { value: new THREE.Color(0.3, 0.35, 0.45) },
    uGndC: { value: new THREE.Color(0.3, 0.25, 0.2) },
    uProj: { value: 1 },
    uBody: { value: new THREE.Vector4() },
    uFootA: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uFootB: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uFade: { value: 1 },
    /** 0 when the Caller stands in terrain shade (no own sun shadow to cast there). */
    uSunVis: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    name: 'caller-ground-shadow',
    uniforms,
    vertexShader: /* glsl */ `
varying vec3 vW;
varying vec3 vN;
void main() {
	vW = position;
	vN = normal;
	gl_Position = projectionMatrix * viewMatrix * vec4( position, 1.0 );
}`,
    fragmentShader: /* glsl */ `
uniform sampler2D uCShadowMap;
uniform mat4 uCShadowMat;
uniform vec4 uCShadowP;
uniform vec3 uCLightW;
uniform vec2 uCRange;
uniform vec3 uSunC;
uniform vec3 uSkyC;
uniform vec3 uGndC;
uniform float uProj;
uniform vec4 uBody;
uniform vec4 uFootA[ 2 ];
uniform vec4 uFootB[ 2 ];
uniform float uFade;
uniform float uSunVis;
varying vec3 vW;
varying vec3 vN;
${GLSL_SELF_SAMPLE}
float segDist( vec3 p, vec3 a, vec3 b ) {
	vec3 ab = b - a;
	float t = clamp( dot( p - a, ab ) / max( dot( ab, ab ), 1e-6 ), 0.0, 1.0 );
	return length( p - a - ab * t );
}
void main() {
	vec3 n = normalize( vN );
	float ndl = max( dot( n, uCLightW ), 0.0 );
	float sh = 0.0;
	if ( uProj > 0.5 && uCShadowP.x > 0.5 && ndl > 0.0 ) {
		vec4 c = uCShadowMat * vec4( vW, 1.0 );
		if ( c.x > 0.0 && c.x < 1.0 && c.y > 0.0 && c.y < 1.0 ) {
			float ref = min( ( dot( vW, - uCLightW ) - uCRange.x ) * uCRange.y, 0.999 ) - uCShadowP.z * 2.0;
			// Blocker search, then a penumbra that grows with blocker distance (the sun is
			// half a degree wide; a little more reads better in a game).
			float bl = 0.0;
			float bn = 0.0;
			for ( int j = -2; j <= 2; j ++ ) {
				for ( int i = -2; i <= 2; i ++ ) {
					float d = cShadowDepth( c.xy + vec2( float( i ), float( j ) ) * uCShadowP.y * 3.0 );
					if ( d < ref ) { bl += d; bn += 1.0; }
				}
			}
			if ( bn > 0.0 ) {
				float gap = ( ref - bl / bn ) / uCRange.y;
				float pen = clamp( gap * 0.011, 0.004, 0.06 ) / ( 2.0 * ${SELF.half.toFixed(2)} );
				float s = 0.0;
				for ( int j = -2; j <= 2; j ++ ) {
					for ( int i = -2; i <= 2; i ++ ) {
						vec2 o = vec2( float( i ), float( j ) ) * 0.5 * pen;
						s += step( cShadowDepth( c.xy + o ), ref );
					}
				}
				sh = s / 25.0;
			}
		}
	}
	vec3 amb = mix( uGndC, uSkyC, 0.5 + 0.5 * n.y );
	vec3 lit = amb + uSunC * ndl;
	vec3 mul = mix( vec3( 1.0 ), amb / max( lit, vec3( 1e-4 ) ), sh * uSunVis );
	// Contact occlusion: under the body, and under each boot (heel to toe).
	float rb = length( vW.xz - uBody.xz );
	float ao = uBody.w * ( 0.6 * exp( - rb * rb / 0.12 ) + 0.4 * exp( - rb * rb / 0.5 ) );
	for ( int k = 0; k < 2; k ++ ) {
		float d = segDist( vW, uFootA[ k ].xyz, uFootB[ k ].xyz );
		ao += uFootA[ k ].w * ( 0.6 * exp( - d * d / 0.0036 ) + 0.4 * exp( - d * d / 0.03 ) );
	}
	mul *= 1.0 - clamp( ao, 0.0, 0.8 );
	gl_FragColor = vec4( mix( vec3( 1.0 ), mul, uFade ), 1.0 );
}`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'caller-ground-shadow';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.matrixAutoUpdate = false;

  const last = { x: NaN, z: NaN, lx: NaN, lz: NaN, len: 0 };
  // Terrain heights on a 0.4 m world lattice, cached (the grid is re-laid every frame while
  // the Caller moves; bilinear lattice heights keep that to a few new samples per frame).
  const LAT = 0.4;
  const cache = new Map();
  const lat = (heightAt, i, k) => {
    const key = i * 1048576 + k;
    let h = cache.get(key);
    if (h === undefined) {
      if (cache.size > 30000) cache.clear();
      h = heightAt(i * LAT, k * LAT);
      cache.set(key, h);
    }
    return h;
  };
  const heightLat = (heightAt, x, z) => {
    const fx = x / LAT;
    const fz = z / LAT;
    const i = Math.floor(fx);
    const k = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - k;
    const a = lat(heightAt, i, k);
    const b = lat(heightAt, i + 1, k);
    const c = lat(heightAt, i, k + 1);
    const d = lat(heightAt, i + 1, k + 1);
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  };
  const n = new THREE.Vector3();
  return {
    mesh,
    uniforms,
    /**
     * Re-lay the grid on the terrain around (x, z), stretched away from the light.
     * @param {(x: number, z: number) => number} heightAt
     * @param {number} x @param {number} z
     * @param {THREE.Vector3} L toward the light
     * @param {boolean} project whether the projected shadow is drawn (else contact only)
     */
    layout(heightAt, x, z, L, project) {
      let hx = L.x;
      let hz = L.z;
      const hl = Math.hypot(hx, hz);
      if (hl < 1e-3) {
        hx = 1;
        hz = 0;
      } else {
        hx /= hl;
        hz /= hl;
      }
      const tanE = L.y / Math.max(hl, 1e-3);
      const len = project ? clamp(2.0 / Math.max(tanE, 0.05) + 0.4, 1.2, GROUND.maxLen) : 0.6;
      if (Math.abs(x - last.x) < 0.01 && Math.abs(z - last.z) < 0.01 && Math.abs(hx - last.lx) < 0.002 && Math.abs(hz - last.lz) < 0.002 && Math.abs(len - last.len) < 0.05) return;
      last.x = x;
      last.z = z;
      last.lx = hx;
      last.lz = hz;
      last.len = len;
      // Across (perpendicular to the sun azimuth) and along (away from the sun).
      const ax = -hz;
      const az = hx;
      for (let r = 0; r < rows; r++) {
        // Denser rows near the feet.
        const v = r / (rows - 1);
        const along = v < 0.3 ? lerp(-GROUND.back, 0.6, v / 0.3) : 0.6 + (len - 0.6) * Math.pow((v - 0.3) / 0.7, 1.5);
        for (let c = 0; c < cols; c++) {
          const u = (c / (cols - 1)) * 2 - 1;
          const w = GROUND.side * (0.7 + 0.3 * Math.min(1, Math.abs(along) / 2));
          const px = x - hx * along + ax * u * w;
          const pz = z - hz * along + az * u * w;
          const k = (r * cols + c) * 3;
          pos[k] = px;
          pos[k + 1] = heightLat(heightAt, px, pz);
          pos[k + 2] = pz;
        }
      }
      // Normals from the grid itself (central differences), then lift 2.5 cm along them.
      const P = (r, c, i) => pos[(clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)) * 3 + i];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const ux = P(r, c + 1, 0) - P(r, c - 1, 0), uy = P(r, c + 1, 1) - P(r, c - 1, 1), uz = P(r, c + 1, 2) - P(r, c - 1, 2);
          const vx = P(r + 1, c, 0) - P(r - 1, c, 0), vy = P(r + 1, c, 1) - P(r - 1, c, 1), vz = P(r + 1, c, 2) - P(r - 1, c, 2);
          n.set(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize();
          if (n.y < 0) n.negate();
          const k = (r * cols + c) * 3;
          nrm[k] = n.x;
          nrm[k + 1] = n.y;
          nrm[k + 2] = n.z;
        }
      }
      for (let k = 0; k < pos.length; k += 3) {
        pos[k] += nrm[k] * 0.025;
        pos[k + 1] += nrm[k + 1] * 0.025;
        pos[k + 2] += nrm[k + 2] * 0.025;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------
// Pose channels.

const CH = {};
[
  'pelX', 'pelY', 'pelZ', 'pelPitch', 'pelYaw', 'pelRoll',
  'spPitch', 'spYaw', 'spRoll', 'chPitch', 'chYaw', 'chRoll',
  'nkPitch', 'hdPitch', 'hdYaw', 'hdRoll',
  'shLp', 'shLr', 'shLy', 'elL', 'wrLp', 'wrLr',
  'shRp', 'shRr', 'shRy', 'elR', 'wrRp', 'wrRr',
  'breath',
  // Not smoothed (feet must not lag the ground):
  'fLx', 'fLy', 'fLz', 'fRx', 'fRy', 'fRz', 'toeL', 'toeR', 'gndL', 'gndR',
].forEach((k, i) => (CH[k] = i));
const NCH = Object.keys(CH).length;
const SMOOTHED = CH.fLx;

/** out += src * w for every channel. */
function addPose(out, src, w) {
  for (let i = 0; i < NCH; i++) out[i] += src[i] * w;
}

// ---------------------------------------------------------------------------------------

/**
 * Build the Caller. The returned object keeps the placeholder's shape (`object3d`,
 * `update(dt, state)`, `dispose`) and adds `sockets`, `plants` and `setPreview`.
 * @param {import('../main.js').Ctx} ctx
 */
export function createRiderMesh(ctx) {
  const qName = ctx.quality?.preset ?? ctx.quality?.level ?? 'medium';
  const budget = CLOTH_BUDGET[qName] ?? CLOTH_BUDGET.medium;
  const root = new THREE.Group();
  root.name = 'caller';
  const rig = new THREE.Group();
  rig.name = 'caller-rig';
  // Built at 1.75 m to the crown; scaled to about 1.78 m with the hair.
  rig.scale.setScalar(1.015);
  root.add(rig);

  // --- Skeleton -------------------------------------------------------------------------
  const bones = [];
  const B = {};
  const bone = (name, parent, x, y, z) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent.add(b);
    B[name] = b;
    bones.push(b);
    return bones.length - 1;
  };
  const iPelvis = bone('pelvis', rig, 0, 0.96, 0);
  const iSpine = bone('spine', B.pelvis, 0, 0.12, 0);
  const iChest = bone('chest', B.spine, 0, 0.22, 0);
  const iNeck = bone('neck', B.chest, 0, 0.17, 0);
  const iHead = bone('head', B.neck, 0, 0.07, -0.005);
  const iSh = {};
  const iEl = {};
  const iWr = {};
  const iHip = {};
  const iKn = {};
  const iAn = {};
  for (const s of [1, -1]) {
    const S = s > 0 ? 'R' : 'L';
    iSh[s] = bone(`shoulder${S}`, B.chest, s * 0.205, 0.13, 0.01);
    iEl[s] = bone(`elbow${S}`, B[`shoulder${S}`], 0, -0.29, 0);
    iWr[s] = bone(`wrist${S}`, B[`elbow${S}`], 0, -0.26, 0);
    iHip[s] = bone(`hip${S}`, B.pelvis, s * 0.095, -0.03, 0);
    iKn[s] = bone(`knee${S}`, B[`hip${S}`], 0, -CONV.thigh, 0);
    iAn[s] = bone(`ankle${S}`, B[`knee${S}`], 0, -CONV.shin, 0);
  }
  const iHornPack = bone('hornPack', B.chest, 0, 0, 0);
  const iHornHand = bone('hornHand', B.wristR, 0, 0, 0);
  // One finger-curl channel per hand: knuckle line, rotating about the rig z axis.
  const iFing = {};
  for (const s of [1, -1]) iFing[s] = bone(`finger${s > 0 ? 'R' : 'L'}`, B[`wrist${s > 0 ? 'R' : 'L'}`], s * -0.004, -0.085, 0);
  // ... and the middle joints and the thumb, so a closed hand is a fist and not a bent paddle.
  const iFingMid = {};
  const iThumb = {};
  for (const s of [1, -1]) {
    const S = s > 0 ? 'R' : 'L';
    iFingMid[s] = bone(`fingerMid${S}`, B[`finger${S}`], s * -0.0055, -0.0275, 0);
    iThumb[s] = bone(`thumb${S}`, B[`wrist${S}`], s * -0.008, -0.029, -0.034);
  }
  // Alternative wear, swapped by scaling (like the horn): goggles on the brow or over the
  // eyes, veil loose at the collar or over the mouth.
  const iGogBrow = bone('gogBrow', B.chest, 0, 0.2, -0.12); // v2/face hook: at rest the goggles hang at the neck
  const iGogEyes = bone('gogEyes', B.head, 0, 0.1, 0);
  // Handhold rope while riding: one strand per hand from a ring on the saddle ahead of the
  // knees; each bone points at its hand and is scaled to the distance (unit tube along +Y).
  const ROPE_ANCHOR = new THREE.Vector3(0, 0.03, -0.66);
  const iRope = {};
  for (const s of [1, -1]) iRope[s] = bone(`rope${s > 0 ? 'R' : 'L'}`, rig, ROPE_ANCHOR.x + s * 0.03, ROPE_ANCHOR.y, ROPE_ANCHOR.z);
  // The horn's strap lies on the cloak over the left shoulder (cape/slung.js): bones at these rings.
  const iStrap = new Map();
  for (const q of STRAP_BONES) iStrap.set(q, bone(`strap${q}`, B.chest, 0, 0, 0));
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  // Rest positions in rig space.
  const Y = { pelvis: 0.96, spine: 1.08, chest: 1.3, neck: 1.47, head: 1.54, shoulder: 1.43, hip: 0.93 };

  // --- Skin weight functions (rest-space position -> bones) ------------------------------
  const torsoW = (y) => {
    if (y < 1.01) setW(iPelvis, 1);
    else if (y < 1.15) blendW(iPelvis, iSpine, (y - 1.01) / 0.14);
    else if (y < 1.22) setW(iSpine, 1);
    else if (y < 1.36) blendW(iSpine, iChest, (y - 1.22) / 0.14);
    else if (y < 1.44) setW(iChest, 1);
    else if (y < 1.5) blendW(iChest, iNeck, (y - 1.44) / 0.06);
    else if (y < 1.56) blendW(iNeck, iHead, (y - 1.5) / 0.06);
    else setW(iHead, 1);
  };
  const armW = (side) => (x, y) => {
    const s = Y.shoulder - y;
    if (s < 0.08) {
      const t = smoothstep(-0.05, 0.08, s);
      setW(iChest, 1 - t, iSh[side], t);
    } else if (s < 0.265) setW(iSh[side], 1);
    else if (s < 0.325) blendW(iSh[side], iEl[side], (s - 0.265) / 0.06);
    else if (s < 0.53) setW(iEl[side], 1);
    else if (s < 0.58) blendW(iEl[side], iWr[side], (s - 0.53) / 0.05);
    else setW(iWr[side], 1);
  };
  const legW = (side) => (x, y) => {
    const s = Y.hip - y;
    if (s < 0.06) blendW(iPelvis, iHip[side], (s + 0.05) / 0.11);
    else if (s < 0.38) setW(iHip[side], 1);
    else if (s < 0.48) blendW(iHip[side], iKn[side], (s - 0.38) / 0.1);
    else if (s < 0.81) setW(iKn[side], 1);
    else if (s < 0.86) blendW(iKn[side], iAn[side], (s - 0.81) / 0.05);
    else setW(iAn[side], 1);
  };
  const bootW = (side) => (x, y) => {
    if (y < 0.11) setW(iAn[side], 1);
    else if (y < 0.17) blendW(iAn[side], iKn[side], (y - 0.11) / 0.06);
    else setW(iKn[side], 1);
  };

  const mats = createMaterials();
  tuneBodyMaterials(mats, COLORS, qName);
  // Integration (wp/sand): the baked far terrain shadow, measured from the feet, so a Caller
  // beyond the sun's cascades still stands in a dune's shadow (and the head can clear it).
  const farShadow = /** @type {any} */ (ctx.world)?.farShadow;
  if (farShadow) {
    for (const k of ['cloth', 'cloak', 'sash', 'sashTail', 'skin', 'eye', 'hair', 'brass', 'lens', 'leather', 'bone', 'rope']) {
      farShadow.install(mats[k], { lift: 'origin' });
    }
  }
  const parts = {
    skin: createPartSet(),
    eye: createPartSet(),
    hair: createPartSet(),
    cloth: createPartSet(),
    cowl: createPartSet(),
    hood: createPartSet(),
    cloak: createPartSet(),
    sash: createPartSet(),
    leather: createPartSet(),
    brass: createPartSet(),
    lens: createPartSet(),
    bone: createPartSet(),
    rope: createPartSet(),
  };
  /** Shapes that only occlude the body in the AO bake (the yoke's rest shape). */
  const occluderParts = createPartSet();
  const noise3 = (x, y, z) =>
    Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 0.5 +
    Math.sin(x * 4.1 + z * 3.3) * 0.3 +
    Math.sin(y * 7.7 + x * 2.2) * 0.2;
  /** Wrapped angular distance. */
  const angDist = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  /** Smoothly interpolated profile table: rows [y, v1, v2, ...], column k. */
  const table = (tab) => (y, k) => {
    if (y <= tab[0][0]) return tab[0][k];
    for (let i = 0; i < tab.length - 1; i++) {
      if (y <= tab[i + 1][0]) {
        const t = (y - tab[i][0]) / (tab[i + 1][0] - tab[i][0]);
        return lerp(tab[i][k], tab[i + 1][k], t * t * (3 - 2 * t));
      }
    }
    return tab[tab.length - 1][k];
  };
  /** Add bone `b` with weight k to the current skin weights (others scaled by 1 - k). */
  const addW = (b, k) => {
    for (let q = 0; q < 3; q++) W.w[q] *= 1 - k;
    W.i[3] = b;
    W.w[3] = k;
  };

  /**
   * A grid surface from a point function (v down the rows, u along the row, both 0..1), with
   * metre UVs, outward normals (checked against the row centroid) and an optional welded seam.
   */
  const gridGeo = (rows, cols, fn, closed = false) => {
    const pos = [];
    const uv = [];
    const p = new THREE.Vector3();
    const colAcc = new Float32Array(cols);
    const prev = new Float32Array(cols * 3);
    for (let r = 0; r < rows; r++) {
      let around = 0;
      let px = 0, py = 0, pz = 0;
      for (let c = 0; c < cols; c++) {
        fn(r / (rows - 1), c / (cols - 1), p);
        if (c > 0) around += Math.hypot(p.x - px, p.y - py, p.z - pz);
        if (r > 0) colAcc[c] += Math.hypot(p.x - prev[c * 3], p.y - prev[c * 3 + 1], p.z - prev[c * 3 + 2]);
        prev[c * 3] = p.x; prev[c * 3 + 1] = p.y; prev[c * 3 + 2] = p.z;
        px = p.x; py = p.y; pz = p.z;
        pos.push(p.x, p.y, p.z);
        uv.push(around, colAcc[c]);
      }
    }
    const idx = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        idx.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mr = Math.floor(rows / 2);
    let cx = 0, cy = 0, cz = 0;
    for (let c = 0; c < cols; c++) {
      cx += pos[(mr * cols + c) * 3];
      cy += pos[(mr * cols + c) * 3 + 1];
      cz += pos[(mr * cols + c) * 3 + 2];
    }
    const k = mr * cols + Math.floor(cols / 2);
    _c.fromBufferAttribute(geo.attributes.position, k).sub(_b.set(cx / cols, cy / cols, cz / cols));
    _n.fromBufferAttribute(geo.attributes.normal, k);
    if (_c.dot(_n) < 0) {
      for (let q = 0; q < idx.length; q += 3) {
        const t = idx[q + 1];
        idx[q + 1] = idx[q + 2];
        idx[q + 2] = t;
      }
      geo.setIndex(idx);
      geo.computeVertexNormals();
    }
    if (closed) {
      const na = geo.attributes.normal.array;
      for (let r = 0; r < rows; r++) {
        const a = r * cols * 3;
        const b = (r * cols + cols - 1) * 3;
        for (let q = 0; q < 3; q++) {
          const m = (na[a + q] + na[b + q]) * 0.5;
          na[a + q] = m;
          na[b + q] = m;
        }
      }
    }
    return geo;
  };

  /**
   * Running stitches: short thread quads along a surface curve. `at(t, p, n)` writes the
   * point and outward normal at t in 0..1; the curve is `length` metres long.
   */
  const stitchRun = (set, at, length, o) => {
    const pitch = o.pitch ?? 0.007;
    const count = Math.max(2, Math.floor(length / pitch));
    const pos = [];
    const nrm = [];
    const idx = [];
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const n0 = new THREE.Vector3();
    const n1 = new THREE.Vector3();
    const side = new THREE.Vector3();
    const t = new THREE.Vector3();
    const w = (o.width ?? 0.0012) * 0.5;
    const lift = o.lift ?? 0.0009;
    for (let k = 0; k < count; k++) {
      const a = k / count;
      const b = a + (0.55 * pitch) / length;
      at(a, p0, n0);
      at(b, p1, n1);
      t.subVectors(p1, p0);
      side.crossVectors(n0, t).normalize().multiplyScalar(w);
      const base = pos.length / 3;
      for (const [p, n] of [[p0, n0], [p1, n1]]) {
        pos.push(p.x + n.x * lift - side.x, p.y + n.y * lift - side.y, p.z + n.z * lift - side.z);
        pos.push(p.x + n.x * lift + side.x, p.y + n.y * lift + side.y, p.z + n.z * lift + side.z);
        nrm.push(n.x, n.y, n.z, n.x, n.y, n.z);
      }
      idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setIndex(idx);
    set.add(geo, { color: o.color, skin: o.skin, noAO: true, ao: 0.9 });
  };

  /** Rounded box (superellipsoid, exponent p) with spherical metre UVs. */
  const roundedBox = (rx, ry, rz, pw, ws = 20, hs = 14) => {
    const g = new THREE.SphereGeometry(1, ws, hs);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    const geo = mergeVertices(g);
    g.dispose();
    const p = geo.attributes.position;
    const uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const s = 1 / Math.pow(Math.abs(x) ** pw + Math.abs(y) ** pw + Math.abs(z) ** pw, 1 / pw);
      uv[i * 2] = Math.atan2(x, -z) * (rx + rz) * 0.5;
      uv[i * 2 + 1] = Math.asin(clamp(y, -1, 1)) * ry;
      p.setXYZ(i, x * s * rx, y * s * ry, z * s * rz);
    }
    geo.computeVertexNormals();
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return geo;
  };

  // --- Torso: the jerkin of oiled dark leather ------------------------------------------
  // Hip length, fitted, side-laced on the left, princess seams front and back, a rolled hem.
  // y, rx (half width), rz (half depth), zc (centre z)
  // The profile is an S: seat behind, lumbar hollow, ribcage and chest forward, shoulder
  // blades behind; narrower than the deltoids at the shoulder line so no edge stands proud
  // of the sleeve tops.
  const TORSO = table([
    [0.845, 0.186, 0.13, 0.012],
    [0.9, 0.178, 0.126, 0.01],
    [0.97, 0.162, 0.113, 0.004],
    [1.05, 0.147, 0.1, -0.004],
    [1.14, 0.153, 0.104, -0.01],
    [1.24, 0.167, 0.115, -0.014],
    [1.33, 0.178, 0.121, -0.012],
    [1.4, 0.184, 0.115, -0.006],
    [1.45, 0.17, 0.098, 0.0],
    [1.482, 0.128, 0.08, 0.004],
    [1.51, 0.066, 0.057, 0.006], // v2/face hook: the collar ends below the jaw, so the neck shows
  ]);
  const LACE_A = -Math.PI / 2;
  const laceBand = (y) => smoothstep(0.885, 0.905, y) * smoothstep(1.3, 1.28, y);
  const jerkinRelief = (y, a) => {
    let l = 0;
    // Side lacing on the left: a slit between two raised edges.
    const d = angDist(a, LACE_A);
    const lb = laceBand(y);
    l += (-0.0028 * smoothstep(0.07, 0.035, d) + 0.0018 * Math.exp(-(((d - 0.075) / 0.022) ** 2))) * lb;
    // Rolled hem and a light flare at the bottom edge.
    l += 0.003 * smoothstep(0.868, 0.85, y);
    // Waist creases where the leather bends.
    l += 0.0009 * Math.sin(y * 170 + a * 2) * smoothstep(0.7, 0.15, Math.abs(a)) * smoothstep(0.99, 1.03, y) * smoothstep(1.17, 1.12, y);
    return l;
  };
  // v2/face hook: the neckline scoops 34 mm down in front, its edge still close round the neck.
  const neckTop = (a) => 1.51 - 0.034 * (0.5 + 0.5 * Math.cos(a)) ** 1.6;
  /** Jerkin surface at height y and angle a (0 front, +a toward +x), lifted along its normal. */
  const torsoPoint = (y, a, lift, out) => {
    const nt = neckTop(a);
    const nk = smoothstep(nt - 0.06, nt, y);
    const yn = y + (1.51 - nt) * nk;
    const rx = TORSO(yn, 1) * (1 - 0.21 * nk);
    const rz = TORSO(yn, 2) + 0.008 * nk * Math.max(0, Math.cos(a));
    const zc = TORSO(yn, 3);
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    let nx = rz * sa;
    let nz = -rx * ca;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const l = jerkinRelief(y, a) + lift;
    return out.set(rx * sa + nx * l, y, zc - rz * ca + nz * l);
  };
  const torsoNormal = (y, a, out) => {
    const rx = TORSO(y, 1);
    const rz = TORSO(y, 2);
    return out.set(rz * Math.sin(a), 0, -rx * Math.cos(a)).normalize();
  };
  const SEAMS = [0.52, -0.52, Math.PI - 0.6, -(Math.PI - 0.6)];
  {
    const y0 = 0.845;
    const y1 = 1.51;
    const geo = gridGeo(
      40,
      77,
      (v, u, out) => {
        const t = v < 0.25 ? v * 0.6 : 0.15 + (v - 0.25) * (0.85 / 0.75);
        const a = u * TAU - Math.PI;
        return torsoPoint(y0 + (Math.min(y1, neckTop(a)) - y0) * t, a, 0, out);
      },
      true,
    );
    parts.leather.add(geo, {
      color: (x, y, z, out) => {
        const a = Math.atan2(x, -(z - TORSO(y, 3)));
        // Panels: front and back a shade lighter than the sides.
        const front = Math.abs(a) < 0.52 || Math.abs(a) > Math.PI - 0.6;
        out.copy(front ? COLORS.jerkin : COLORS.jerkinSide);
        out.multiplyScalar(0.94 + 0.08 * noise3(x * 3, y * 4, z * 3) * 0.5 + 0.04);
        // Worn edges: along the seams, the lacing edges and the hem.
        let wear = 0;
        for (const s of SEAMS) wear = Math.max(wear, Math.exp(-((angDist(a, s) / 0.03) ** 2)));
        const d = angDist(a, LACE_A);
        wear = Math.max(wear, Math.exp(-(((d - 0.075) / 0.025) ** 2)) * laceBand(y));
        wear = Math.max(wear, 0.7 * smoothstep(0.862, 0.848, y));
        wear = Math.max(wear, 0.6 * smoothstep(1.47, 1.5, y));
        out.lerp(COLORS.jerkinEdge, 0.55 * wear);
        // The slit shows the undershirt.
        if (laceBand(y) > 0.5 && d < 0.05) out.copy(COLORS.shirt).multiplyScalar(0.7);
      },
      dirt: (x, y) => 0.08 * smoothstep(0.95, 0.85, y),
      skin: (x, y) => torsoW(y),
    });
    // Welt seams (raised piping) with thread on both sides.
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (const s of SEAMS) {
      const back = Math.abs(s) > 1.5;
      const aAt = (y) => s + Math.sign(s) * (back ? -0.2 : 0.24) * smoothstep(1.28, 1.45, y);
      const yA = 0.858;
      const yB = 1.455;
      const welt = sweep({
        rings: 36,
        radial: 5,
        path: (t, out) => torsoPoint(yA + (yB - yA) * t, aAt(yA + (yB - yA) * t), 0.0004, out),
        radius: () => 0.0017,
      });
      parts.leather.add(welt, { color: COLORS.jerkinEdge.clone().multiplyScalar(0.85), skin: (x, y) => torsoW(y) });
      for (const side of [-1, 1]) {
        stitchRun(
          parts.rope,
          (t, out, nOut) => {
            const y = yA + (yB - yA) * t;
            const r = TORSO(y, 1);
            torsoPoint(y, aAt(y) + (side * 0.0045) / r, 0.0003, out);
            torsoNormal(y, aAt(y), nOut);
            return out;
          },
          yB - yA,
          { color: COLORS.thread, skin: (x, y) => torsoW(y) },
        );
      }
    }
    // Hem stitching.
    stitchRun(
      parts.rope,
      (t, out, nOut) => {
        const a = t * TAU - Math.PI;
        torsoPoint(0.874, a, 0.0006, out);
        return torsoNormal(0.874, a, nOut);
      },
      1.0,
      { color: COLORS.thread, skin: (x, y) => torsoW(y), pitch: 0.008 },
    );
    // Side lacing: brass eyelets either side of the slit, crossed laces.
    const eyes = [];
    for (let k = 0; k < 11; k++) {
      const y = 0.915 + k * 0.035;
      for (const side of [-1, 1]) {
        const a = LACE_A + side * 0.062;
        torsoPoint(y, a, 0.0012, p);
        torsoNormal(y, a, n);
        eyes.push({ p: p.clone(), n: n.clone(), side, k });
        const ring = new THREE.TorusGeometry(0.0042, 0.0013, 4, 8);
        ring.applyMatrix4(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n), new THREE.Vector3(1, 1, 1)));
        parts.brass.add(ring, { color: COLORS.brass, skin: (x, yy) => torsoW(yy), noAO: true });
      }
    }
    for (const startSide of [-1, 1]) {
      const pts = [];
      for (let k = 0; k < 11; k++) {
        const e = eyes.find((q) => q.k === k && q.side === (k % 2 === 0 ? startSide : -startSide));
        pts.push([e.p.x + e.n.x * 0.0018, e.p.y, e.p.z + e.n.z * 0.0018]);
      }
      const lace = sweep({ rings: 60, radial: 5, path: curvePath(pts), radius: () => 0.0017 });
      parts.rope.add(lace, { color: COLORS.rope.clone().multiplyScalar(0.8), skin: (x, y) => torsoW(y), noAO: true });
    }
    // Armhole bindings, where the undershirt sleeve leaves the jerkin.
    // A flat stitched binding round each armhole (a band lying on the sleeve top, not a ring
    // standing off it).
    for (const s of [1, -1]) {
      const cx = s * 0.172;
      const cy = 1.4;
      const ah = (t, out) => {
        const a = t * TAU;
        return out.set(cx + s * 0.012 * (1 - Math.cos(a)) * 0.5, cy + 0.06 * Math.cos(a), -0.002 - 0.052 * Math.sin(a));
      };
      const band = sweep({
        rings: 48,
        radial: 8,
        path: ah,
        normal: new THREE.Vector3(s, 0, 0),
        radius: (t, a) => ellR(a, 0.0018, 0.0075),
        loop: true,
      });
      const bindW = (x, y) => {
        const k = smoothstep(1.46, 1.34, y);
        setW(iChest, 0.6 + 0.2 * k, iSh[s], 0.4 - 0.2 * k);
      };
      parts.leather.add(band, { color: COLORS.jerkin.clone().lerp(COLORS.jerkinEdge, 0.35), skin: bindW });
      stitchRun(
        parts.rope,
        (t, out, nOut) => {
          ah(t, out);
          out.x += s * 0.0024;
          return nOut.set(s, 0, 0);
        },
        0.36,
        { color: COLORS.thread.clone().multiplyScalar(0.85), skin: bindW, pitch: 0.008 },
      );
    }
    // Seat of the trousers under the jerkin hem.
    const seat = blob(0, 0.885, 0.012, 0.148, 0.07, 0.112, 28, 16);
    parts.cloth.add(seat, { color: COLORS.trousers, dirt: 0.2, skin: iPelvis });
  }

  // --- Neck --------------------------------------------------------------------------------
  {
    const neck = sweep({ rings: 8, radial: 20, path: vline(0, 1.44, 1.575, 0.006), radius: (t, a) => ellR(a, 0.039, 0.0375) }); // v2/face hook (round 8: the head's neck is 88 mm wide): inside the head's neck (it showed as a darker strip behind the jaw)
    parts.skin.add(neck, { color: COLORS.skin.clone().multiplyScalar(0.94), skin: (x, y) => torsoW(y) });
  }

  // --- Head: skull, a plain original face, eyes under real lids, ears ---------------------
  // Head-local metric face coordinates: X right, Yf up from the eye line (the head centre),
  // relief along the radial direction in metres. The face is generic and original: brow
  // ridge, eye sockets, nose with bridge, tip and wings, modelled lips, chin and jaw angle.
  const HC = new THREE.Vector3(0, 1.635, -0.005);
  const HR = { x: 0.077, y: 0.115, z: 0.099 };
  const g2 = (X, Y, cx, cy, sx, sy) => Math.exp(-(((X - cx) / sx) ** 2) - ((Y - cy) / sy) ** 2);
  /** Face relief for a unit direction d (narrows the jaw by editing d). */
  const faceDisp = (d) => {
    // Jaw narrows toward the chin; the back of the skull is rounder; the underside of the
    // jaw is flatter.
    const lowJ = smoothstep(-0.15, -0.95, d.y);
    d.x *= 1 - 0.16 * lowJ;
    if (d.z > 0) d.z *= 1 - 0.12 * lowJ;
    const X = d.x * HR.x;
    const Yf = d.y * HR.y;
    const front = smoothstep(-0.25, -0.75, d.z);
    let off = 0;
    for (const s of [-1, 1]) {
      off += 0.0085 * g2(X, Yf, s * 0.028, 0.024, 0.02, 0.0075); // brow ridge over each eye
      off += 0.0035 * g2(X, Yf, s * 0.05, 0.019, 0.012, 0.01); // brow tail
      off -= 0.005 * g2(X, Yf, s * 0.068, 0.03, 0.012, 0.025); // temple
      off -= 0.006 * g2(X, Yf, s * 0.031, 0.012, 0.016, 0.006); // under the brow (upper orbit)
      off += 0.0045 * g2(X, Yf, s * 0.038, -0.02, 0.02, 0.045); // flatter mid-face
      off += 0.0045 * g2(X, Yf, s * 0.023, -0.024, 0.011, 0.016); // beside the nose, under the eye
      off += 0.0075 * g2(X, Yf, s * 0.051, -0.019, 0.016, 0.011); // cheekbone
      off -= 0.004 * g2(X, Yf, s * 0.047, -0.053, 0.013, 0.015); // cheek hollow
      off -= 0.0025 * g2(X, Yf, s * 0.024, -0.05, 0.004, 0.014); // nasolabial fold
      off += 0.002 * g2(X, Yf, s * 0.032, -0.044, 0.008, 0.012); // cheek above the fold
      off += 0.0045 * g2(X, Yf, s * 0.056, -0.088, 0.012, 0.012); // jaw angle
      off += 0.006 * g2(X, Yf, s * 0.0135, -0.036, 0.005, 0.005); // nostril wing
      off -= 0.0016 * g2(X, Yf, s * 0.0195, -0.034, 0.0022, 0.006); // alar crease
      off -= 0.003 * g2(X, Yf, s * 0.022, -0.0625, 0.004, 0.004); // mouth corners
    }
    off += 0.003 * g2(X, Yf, 0, 0.055, 0.05, 0.03); // forehead
    off += 0.004 * g2(X, Yf, 0, 0.02, 0.011, 0.007); // glabella
    // Nose: a narrow bridge from just below the brows to the tip, then a rounded tip.
    const along = clamp((0.004 - Yf) / 0.032, 0, 1);
    const wb = 0.0036 + 0.0026 * along;
    const active = smoothstep(-0.04, -0.03, Yf) * smoothstep(0.014, 0.006, Yf);
    off += (0.001 + 0.013 * Math.pow(along, 1.15)) * Math.exp(-((X / wb) ** 2)) * active;
    off += 0.0095 * g2(X, Yf, 0, -0.0315, 0.0062, 0.0062); // tip
    off += 0.003 * g2(X, Yf, 0, -0.055, 0.03, 0.02); // muzzle
    off += 0.0035 * g2(X, Yf, 0, -0.051, 0.011, 0.007); // under the nose
    off -= 0.0012 * g2(X, Yf, 0, -0.051, 0.0025, 0.006); // philtrum
    off += 0.0055 * g2(X, Yf, 0, -0.058, 0.017, 0.0038); // upper lip
    off -= 0.0045 * g2(X, Yf, 0, -0.0625, 0.021, 0.0014); // mouth line
    off += 0.0065 * g2(X, Yf, 0, -0.0675, 0.015, 0.0045); // lower lip
    off -= 0.003 * g2(X, Yf, 0, -0.077, 0.014, 0.004); // under the lower lip
    off += 0.011 * g2(X, Yf, 0, -0.093, 0.016, 0.012); // chin
    off += 0.004 * g2(X, Yf, 0, -0.098, 0.026, 0.01); // chin width
    return off * front;
  };
  /** Point on the face surface (without the eye sockets) at face coordinates (X, Yf), rig space. */
  const facePoint = (X, Yf, out) => {
    const d = new THREE.Vector3(X / HR.x, Yf / HR.y, 0);
    d.z = -Math.sqrt(Math.max(0, 1 - d.x * d.x - d.y * d.y));
    const dd = d.clone();
    const off = faceDisp(dd);
    const len = Math.hypot(dd.x * HR.x, dd.y * HR.y, dd.z * HR.z);
    const s = 1 + off / len;
    return out.set(HC.x + dd.x * HR.x * s, HC.y + dd.y * HR.y * s, HC.z + dd.z * HR.z * s);
  };
  /** Relief at face coordinates, for the cavity shading baked into the skin colour. */
  const faceRelief = (X, Yf) => {
    const d = new THREE.Vector3(X / HR.x, Yf / HR.y, 0);
    d.z = -Math.sqrt(Math.max(0, 1 - d.x * d.x - d.y * d.y));
    return faceDisp(d);
  };
  // Hairline: the lowest unit-sphere height (d.y) with hair, by azimuth from the front.
  const HAIR_LIMIT = [
    [0, 0.6],
    [0.5, 0.58],
    [0.85, 0.44],
    [1.2, 0.32],
    [1.55, 0.27],
    [1.95, 0.12],
    [2.25, -0.22],
    [2.7, -0.5],
    [Math.PI, -0.58],
  ];
  const hairLimit = (th) => {
    const a = Math.abs(th);
    for (let i = 0; i < HAIR_LIMIT.length - 1; i++) {
      if (a <= HAIR_LIMIT[i + 1][0]) return lerp(HAIR_LIMIT[i][1], HAIR_LIMIT[i + 1][1], (a - HAIR_LIMIT[i][0]) / (HAIR_LIMIT[i + 1][0] - HAIR_LIMIT[i][0]));
    }
    return HAIR_LIMIT[HAIR_LIMIT.length - 1][1];
  };
  /** 0..1 hair coverage at a unit direction from the head centre (a soft hairline). */
  const hairMask = (dx, dy, dz) => {
    const th = Math.atan2(dx, -dz);
    // An uneven hairline (a little higher at the temples, irregular along the front).
    const jag = 0.035 * Math.sin(th * 7 + 0.5) + 0.02 * Math.sin(th * 17 + 2.1) + 0.05 * smoothstep(0.3, 0.8, Math.abs(th)) * smoothstep(1.4, 1.0, Math.abs(th));
    return smoothstep(-0.06, 0.05, dy - hairLimit(th) - jag);
  };

  // Eyes: centre, radius and frames. The opening (palpebral fissure) is an almond in the
  // lids' angle space round the eyeball: alpha across (toward the outer corner), beta up.
  const EYE = { r: 0.0124, X: 0.032, Yf: 0.003, apexBehindBrow: 0.008, A0: 1.28, up: 0.36, down: 0.4, tilt: 0.05, out: 0.08, conv: 0.02 };
  const eyeC = {};
  const eyeFrame = {};
  for (const s of [-1, 1]) {
    const brow = facePoint(s * EYE.X, 0.024, new THREE.Vector3());
    const c = new THREE.Vector3(HC.x + s * EYE.X, HC.y + EYE.Yf, brow.z + EYE.apexBehindBrow + EYE.r);
    eyeC[s] = c;
    // Lid frame: forward turned a little outward with the face; out toward the outer corner.
    const f = new THREE.Vector3(s * Math.sin(EYE.out), 0, -Math.cos(EYE.out));
    const o = new THREE.Vector3(s * Math.cos(EYE.out), 0, s * s * Math.sin(EYE.out));
    eyeFrame[s] = { f, o, u: new THREE.Vector3(0, 1, 0) };
  }
  const lidUp = (a) => EYE.up * Math.pow(Math.max(0, 1 - (a / EYE.A0) ** 2), 0.75) + EYE.tilt * a;
  const lidDown = (a) => -EYE.down * Math.pow(Math.max(0, 1 - (a / EYE.A0) ** 2), 0.9) + EYE.tilt * a;
  /** Direction from the eye centre at lid angles (alpha, beta). */
  const lidDir = (s, a, b, out) => {
    const F = eyeFrame[s];
    return out
      .copy(F.f)
      .multiplyScalar(Math.cos(b) * Math.cos(a))
      .addScaledVector(F.o, Math.cos(b) * Math.sin(a))
      .addScaledVector(F.u, Math.sin(b));
  };
  /** Lid angles of a rig-space point round eye s: { a, b, g } (g: angle from the lid axis). */
  const lidAngles = (s, p) => {
    const F = eyeFrame[s];
    const q = p.clone().sub(eyeC[s]);
    const fz = q.dot(F.f);
    const ox = q.dot(F.o);
    const uy = q.dot(F.u);
    return { a: Math.atan2(ox, fz), b: Math.atan2(uy, Math.hypot(ox, fz)), g: Math.acos(clamp(fz / Math.max(q.length(), 1e-9), -1, 1)), len: q.length() };
  };
  const head = createCallerHead(ctx, { parts, occluderParts, skeleton, bones: { chest: iChest, neck: iNeck, head: iHead }, riderShader, shared: mats.shared, env: mats.env, farShadow });
  if (!head) {
    // Head surface, denser where the face is (fine nose, lips and lid creases).
    const warp = (n, lo, hi, centre, width, gain) => {
      const N = 2048;
      const cum = new Float32Array(N + 1);
      for (let i = 1; i <= N; i++) {
        const x = lo + ((hi - lo) * (i - 0.5)) / N;
        cum[i] = cum[i - 1] + 1 + gain * Math.exp(-(((x - centre) / width) ** 2));
      }
      const out = new Float32Array(n);
      let j = 0;
      for (let k = 0; k < n; k++) {
        const target = (cum[N] * k) / (n - 1);
        while (j < N && cum[j + 1] < target) j++;
        const t = cum[j + 1] > cum[j] ? (target - cum[j]) / (cum[j + 1] - cum[j]) : 0;
        out[k] = lo + ((hi - lo) * (j + clamp(t, 0, 1))) / N;
      }
      return out;
    };
    const ROWS = 86;
    const COLS = 108;
    const th = warp(ROWS, 0, Math.PI, 1.72, 0.62, 1.5);
    const ph = warp(COLS, -Math.PI, Math.PI, 0, 0.72, 1.7);
    const d = new THREE.Vector3();
    const head = gridGeo(
      ROWS,
      COLS,
      (v, u, out) => {
        const t = th[Math.round(v * (ROWS - 1))];
        const p = ph[Math.round(u * (COLS - 1))];
        d.set(Math.sin(t) * Math.sin(p), Math.cos(t), -Math.sin(t) * Math.cos(p));
        const off = faceDisp(d);
        const len = Math.hypot(d.x * HR.x, d.y * HR.y, d.z * HR.z);
        const k = 1 + off / Math.max(1e-6, len);
        return out.set(HC.x + d.x * HR.x * k, HC.y + d.y * HR.y * k, HC.z + d.z * HR.z * k);
      },
      true,
    );
    // Eye sockets: inside the opening the skin sinks behind the eyeball; round it, it lies
    // just under the lids, which cover the transition; further out it returns to the face.
    const P = head.attributes.position;
    const p = new THREE.Vector3();
    const dir = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) {
      p.fromBufferAttribute(P, i);
      for (const s of [-1, 1]) {
        if ((p.x - HC.x) * s < 0.004) continue;
        const L = lidAngles(s, p);
        if (L.g > 1.55) continue;
        const dOpen = Math.max(L.b - lidUp(L.a), lidDown(L.a) - L.b, Math.abs(L.a) - EYE.A0);
        const R = lerp(EYE.r - 0.003, EYE.r + 0.0016, smoothstep(0.02, 0.22, dOpen));
        // Only the opening and a band round it: the rest of the socket keeps the face's own
        // shape, and the lids tuck under it where it rises above them.
        const w = (1 - smoothstep(0.2, 0.42, dOpen)) * (1 - smoothstep(1.35, 1.55, L.g));
        if (w <= 0) continue;
        dir.copy(p).sub(eyeC[s]).normalize();
        const target = dir.multiplyScalar(R).add(eyeC[s]);
        // Only ever pull the skin in (toward the eye), never push it out.
        if (L.len > R) p.lerp(target, w);
        P.setXYZ(i, p.x, p.y, p.z);
      }
    }
    head.computeVertexNormals();
    const dv = new THREE.Vector3();
    parts.skin.add(head, {
      color: (x, y, z, out) => {
        const X = x - HC.x;
        const Yf = y - HC.y;
        const front = smoothstep(-0.03, -0.07, z - HC.z);
        out.copy(COLORS.skin);
        // A little sun wear: warmer cheeks, nose and forehead, paler under the jaw.
        const ruddy = Math.exp(-(((Math.abs(X) - 0.04) / 0.022) ** 2) - ((Yf + 0.02) / 0.02) ** 2) + Math.exp(-((X / 0.012) ** 2) - ((Yf + 0.03) / 0.015) ** 2) + 0.5 * Math.exp(-((X / 0.04) ** 2) - ((Yf - 0.05) / 0.02) ** 2);
        out.lerp(COLORS.skinRuddy, 0.2 * clamp(ruddy, 0, 1) * front);
        out.multiplyScalar(1 - 0.08 * smoothstep(-0.07, -0.11, Yf));
        // Light stubble on the jaw, chin and upper lip.
        const jaw = smoothstep(-0.035, -0.08, Yf) * (1 - Math.exp(-((X / 0.018) ** 2) - ((Yf + 0.064) / 0.011) ** 2) * 0.85);
        const lipZone = Math.exp(-((X / 0.022) ** 2) - ((Yf + 0.054) / 0.006) ** 2);
        const beard = Math.max(jaw * smoothstep(-0.05, -0.02, -Math.abs(X) * 0.6 + Yf * -0.3), lipZone * 0.8);
        out.lerp(COLORS.stubble, 0.16 * clamp(beard, 0, 1));
        // Lips, a shade darker at the line between them.
        const lips = Math.exp(-((X / 0.017) ** 2) - ((Yf + 0.0635) / 0.0062) ** 2);
        out.lerp(COLORS.lip, 0.6 * lips * front);
        out.multiplyScalar(1 - 0.25 * g2(X, Yf, 0, -0.0625, 0.019, 0.0012) * front);
        // Nostrils: dark openings under the tip.
        for (const s of [-1, 1]) out.multiplyScalar(1 - 0.75 * g2(X, Yf, s * 0.0085, -0.043, 0.0038, 0.0022) * front);
        // Brows: hair over the brow ridge, thicker toward the nose.
        for (const s of [-1, 1]) {
          const bx = (X - s * 0.029) / 0.019;
          const by = (Yf - 0.0225 - 0.0035 * (1 - bx * bx) + 0.0025 * bx * s) / (0.0042 * (1.15 - 0.3 * bx * s));
          out.lerp(COLORS.brow, 0.92 * Math.exp(-bx * bx * bx * bx - by * by) * front);
          // A darker socket under the brow and a soft shadow under the eye.
          out.multiplyScalar(1 - 0.12 * g2(X, Yf, s * 0.031, 0.011, 0.016, 0.006) * front - 0.1 * g2(X, Yf, s * 0.03, -0.012, 0.015, 0.005) * front);
        }
        // Cavity: hollows darker, crests a little lighter (relief the voxel AO cannot see).
        if (front > 0.01) {
          const e = 0.005;
          const c0 = faceRelief(X, Yf);
          const cav = c0 - 0.25 * (faceRelief(X + e, Yf) + faceRelief(X - e, Yf) + faceRelief(X, Yf + e) + faceRelief(X, Yf - e));
          out.multiplyScalar(1 + clamp(cav * 35, -0.3, 0.1) * front);
        }
        // Scalp under the hair cards takes the hair colour.
        dv.set(X / HR.x, Yf / HR.y, (z - HC.z) / HR.z).normalize();
        out.lerp(COLORS.hair, 0.9 * hairMask(dv.x, dv.y, dv.z));
      },
      // Stubble mask (0..1) on the face, 1 + hair coverage on the scalp (read by the shader).
      dirt: (x, y, z) => {
        const X = x - HC.x;
        const Yf = y - HC.y;
        dv.set(X / HR.x, Yf / HR.y, (z - HC.z) / HR.z).normalize();
        const hm = hairMask(dv.x, dv.y, dv.z);
        if (hm > 0.02) return 1 + hm;
        const jaw = smoothstep(-0.035, -0.08, Yf) * (1 - Math.exp(-((X / 0.018) ** 2) - ((Yf + 0.064) / 0.011) ** 2) * 0.85);
        const lipZone = Math.exp(-((X / 0.022) ** 2) - ((Yf + 0.054) / 0.006) ** 2);
        const lips = Math.exp(-((X / 0.017) ** 2) - ((Yf + 0.0635) / 0.0062) ** 2);
        const m = Math.max(jaw * smoothstep(-0.05, -0.02, -Math.abs(X) * 0.6 + Yf * -0.3), lipZone * 0.8) * (1 - lips);
        return clamp(m, 0, 1) * smoothstep(0.02, -0.04, z - HC.z) * 0.8;
      },
      skin: (x, y) => (y < 1.535 ? blendW(iNeck, iHead, (y - 1.505) / 0.03) : setW(iHead, 1)),
    });

    // Eyeballs: sclera, a dark brown iris about 11.6 mm across with a darker limbal ring,
    // a pupil and a slight corneal bulge; looking straight ahead, converging a little.
    for (const s of [-1, 1]) {
      const c = eyeC[s];
      const r = EYE.r;
      const gaze = new THREE.Vector3(-s * Math.sin(EYE.conv), 0, -Math.cos(EYE.conv));
      const iris = Math.asin(0.0058 / r);
      const ball = blob(0, 0, 0, r, r, r, 26, 20, (dd) => {
        const cg = dd.dot(gaze);
        return 0.0008 * smoothstep(Math.cos(iris * 1.05), Math.cos(iris * 0.5), cg);
      });
      ball.translate(c.x, c.y, c.z);
      const q = new THREE.Vector3();
      parts.eye.add(ball, {
        color: (x, y, z, out) => {
          q.set(x - c.x, y - c.y, z - c.z).normalize();
          const ang = Math.acos(clamp(q.dot(gaze), -1, 1));
          if (ang < iris * 0.3) out.copy(COLORS.pupil);
          else if (ang < iris) {
            const t = (ang - iris * 0.3) / (iris * 0.7);
            const streak = 0.85 + 0.15 * Math.sin(Math.atan2(q.y, q.x * s) * 23);
            out.copy(COLORS.iris).multiplyScalar(lerp(1.25, 0.8, t) * streak);
            out.lerp(COLORS.pupil, 0.6 * smoothstep(0.82, 1, t));
          } else {
            out.copy(COLORS.sclera);
            // Warmer and darker toward the corners.
            const side = Math.abs(q.x) / Math.max(1e-6, Math.hypot(q.x, q.y, q.z));
            out.lerp(COLORS.skinRuddy, 0.2 * smoothstep(0.5, 0.95, side));
          }
        },
        noAO: true,
        ao: 0.85,
        skin: iHead,
      });
    }

    // Lids: thin shells over the eyeball with a rounded margin and dark lashes along it;
    // their outer parts tuck under the skin round the socket (the GPU resolves that crease).
    for (const s of [-1, 1]) {
      const c = eyeC[s];
      for (const upper of [true, false]) {
        const span = upper ? 1.05 : 0.85;
        const AMAX = EYE.A0 + 0.35;
        const lid = gridGeo(12, 30, (v, u, out) => {
          const a = (u * 2 - 1) * AMAX;
          const m = upper ? lidUp(a) : lidDown(a);
          // Rows: the inner lip of the margin (tucked a little back), then outward.
          const sv = v * v;
          const b = upper ? m + span * sv - 0.03 * (1 - smoothstep(0, 0.08, v)) : m - span * sv + 0.03 * (1 - smoothstep(0, 0.08, v));
          const thick = upper ? 0.0024 : 0.0018;
          const R = EYE.r + 0.0004 + thick * smoothstep(0.0, 0.12, v) + (upper ? 0.0012 : 0.0006) * smoothstep(0.4, 1, v);
          lidDir(s, a, b, dir);
          return out.copy(c).addScaledVector(dir, R);
        });
        parts.skin.add(lid, {
          color: (x, y, z, out) => {
            const L = lidAngles(s, new THREE.Vector3(x, y, z));
            const m = upper ? lidUp(L.a) : lidDown(L.a);
            const dist = Math.abs(L.b - m);
            out.copy(COLORS.skin).lerp(COLORS.skinRuddy, 0.25);
            // Lashes along the margin (heavier above), a little pink at the inner corner.
            out.lerp(COLORS.brow, (upper ? 0.85 : 0.45) * (1 - smoothstep(0.02, upper ? 0.09 : 0.06, dist)) * smoothstep(EYE.A0 + 0.1, EYE.A0 - 0.2, Math.abs(L.a)));
            out.lerp(COLORS.lip, 0.35 * smoothstep(-0.6, -1.0, L.a) * (1 - smoothstep(0.0, 0.25, dist)));
            // A soft shadow in the lid crease above.
            if (upper) out.multiplyScalar(1 - 0.18 * smoothstep(0.3, 0.6, dist) * (1 - smoothstep(0.7, 1.0, dist)));
          },
          ao: 0.85,
          noAO: true,
          skin: iHead,
        });
      }
    }

    // Ears: a cupped shell with a rolled rim and a lobe, standing a little off the skull.
    for (const s of [-1, 1]) {
      const M = new THREE.Matrix4()
        .makeRotationZ(-s * 0.2)
        .premultiply(new THREE.Matrix4().makeRotationY(-s * 0.32))
        .premultiply(new THREE.Matrix4().makeRotationX(0.18))
        .setPosition(s * (HR.x + 0.0015), HC.y - 0.006, HC.z + 0.014);
      const shell = blob(0, 0, 0, 0.0085, 0.031, 0.019, 22, 18, (dd) => {
        // Concha: a hollow on the outer face, deepest just below the centre.
        const outer = smoothstep(0.1, 0.6, dd.x * s);
        return -0.0055 * outer * Math.exp(-(((dd.y + 0.15) / 0.5) ** 2) - (dd.z / 0.55) ** 2);
      });
      shell.applyMatrix4(M);
      const rim = sweep({
        rings: 26,
        radial: 8,
        path: (t, out) => {
          const th = lerp(-0.6, Math.PI * 0.95, t);
          return out.set(s * 0.005, 0.028 * Math.cos(th), 0.0175 * Math.sin(th) + 0.002);
        },
        radius: (t) => lerp(0.0042, 0.003, t) * (1 + 0.5 * smoothstep(0.85, 1, t)),
        capStart: true,
        capEnd: true,
      });
      rim.applyMatrix4(M);
      const lobe = blob(s * 0.002, -0.028, 0.006, 0.0045, 0.0075, 0.0065, 12, 10);
      lobe.applyMatrix4(M);
      const earColor = (x, y, z, out) => out.copy(COLORS.skin).lerp(COLORS.skinRuddy, 0.45);
      parts.skin.add(shell, { color: earColor, skin: iHead });
      parts.skin.add(rim, { color: earColor, skin: iHead });
      parts.skin.add(lobe, { color: earColor, skin: iHead });
    }
  }

  // --- Hair: short, dark and tousled, from layered hair cards --------------------------------
  if (!head) {
    const pos = [];
    const nrm = [];
    const uvs = [];
    const cols = [];
    const idx = [];
    const tmpN = new THREE.Vector3();
    const scalpN = (dir, out) => out.set(dir.x / HR.x, dir.y / HR.y, dir.z / HR.z).normalize();
    const onScalp = (dir, h, out) => out.set(HC.x + dir.x * HR.x, HC.y + dir.y * HR.y, HC.z + dir.z * HR.z).addScaledVector(scalpN(dir, tmpN), h);
    const toDir = (pt, out) => out.set((pt.x - HC.x) / HR.x, (pt.y - HC.y) / HR.y, (pt.z - HC.z) / HR.z).normalize();
    const crown = new THREE.Vector3(-0.15, 0.82, 0.55).normalize();
    let rs = 777;
    const rnd = () => {
      rs = (rs * 16807) % 2147483647;
      return rs / 2147483647;
    };
    const d = new THREE.Vector3();
    const n = new THREE.Vector3();
    const f = new THREE.Vector3();
    const side = new THREE.Vector3();
    const p = new THREE.Vector3();
    const q = new THREE.Vector3();
    const c = new THREE.Color();
    // Four overlapping layers: a dense flat base rooted at the scalp, two looser layers over
    // it, and a sparse top of longer, lifted strands that breaks the outline.
    const layers = [
      { N: 1150, h0: 0.0015, h1: 0.005, len: [0.03, 0.05], w: [0.016, 0.024], tw: 0.2 },
      { N: 780, h0: 0.005, h1: 0.011, len: [0.04, 0.065], w: [0.018, 0.026], tw: 0.45 },
      { N: 560, h0: 0.009, h1: 0.016, len: [0.045, 0.075], w: [0.018, 0.028], tw: 0.7 },
      { N: 220, h0: 0.012, h1: 0.026, len: [0.05, 0.085], w: [0.01, 0.016], tw: 1.1, stray: true },
    ];
    const SEG = 3;
    for (const L of layers) {
      for (let i = 0; i < L.N; i++) {
        const y = 1 - (2 * (i + 0.5)) / L.N;
        const rr = Math.sqrt(1 - y * y);
        const ph = i * 2.399963;
        d.set(Math.cos(ph) * rr, y, Math.sin(ph) * rr);
        const th = Math.atan2(d.x, -d.z);
        const m = hairMask(d.x, d.y, d.z);
        if (m < 0.05 || rnd() > m) continue;
        scalpN(d, n);
        // Flow: away from the crown, swept forward and to the right over the brow, falling
        // with gravity at the sides and back; each card jittered.
        f.copy(d).sub(crown);
        if (f.lengthSq() < 0.03) f.set(rnd() - 0.5, 0, rnd() - 0.5);
        const fr = smoothstep(1.2, 0.5, Math.abs(th)) * smoothstep(0.2, 0.55, d.y);
        f.lerp(q.set(0.45, -0.3, -1), fr * 0.75);
        f.y -= 0.4 * (1 - fr);
        f.addScaledVector(n, -f.dot(n)).normalize();
        f.applyAxisAngle(n, (rnd() - 0.5) * 0.9);
        const len = lerp(L.len[0], L.len[1], rnd()) * (1 - 0.3 * fr);
        const w = lerp(L.w[0], L.w[1], rnd());
        const twist = (rnd() - 0.5) * L.tw * 2;
        const lift = L.stray ? 0.008 + 0.012 * rnd() : rnd() < 0.25 ? (0.003 + 0.006 * rnd()) * (1 - 0.85 * fr) : 0;
        if (L.stray && fr > 0.4) continue;
        const tint = 0.82 + 0.3 * rnd();
        const base = pos.length / 3;
        onScalp(d, L.h0, p);
        for (let k = 0; k <= SEG; k++) {
          const s = k / SEG;
          if (k > 0) {
            // Step along the scalp, then keep the strand off the brow and above the ears.
            q.copy(p).addScaledVector(f, len / SEG);
            toDir(q, d);
            const lim = hairLimit(Math.atan2(d.x, -d.z));
            const minY = Math.abs(Math.atan2(d.x, -d.z)) < 1.0 ? lim - 0.1 : lim - 0.06;
            if (d.y < minY) {
              d.y = minY;
              d.normalize();
            }
            const prevP = p.clone();
            onScalp(d, lerp(L.h0, L.h1, s) + lift * s * s, p);
            f.subVectors(p, prevP);
            scalpN(d, n);
            f.addScaledVector(n, -f.dot(n));
            if (f.lengthSq() < 1e-10) f.set(0, -1, 0);
            f.normalize();
            f.y -= 0.12 * (1 - fr);
            f.addScaledVector(n, -f.dot(n)).normalize();
          }
          side.crossVectors(n, f).normalize();
          const hw = (w / 2) * (1 - 0.45 * s);
          const ct = Math.cos(twist * s);
          const st = Math.sin(twist * s);
          for (const sg of [-1, 1]) {
            const ox = (side.x * ct + n.x * st) * hw * sg;
            const oy = (side.y * ct + n.y * st) * hw * sg;
            const oz = (side.z * ct + n.z * st) * hw * sg;
            pos.push(p.x + ox, p.y + oy, p.z + oz);
            nrm.push(n.x, n.y, n.z);
            uvs.push(sg < 0 ? 0 : 1, s);
            c.copy(COLORS.hair).multiplyScalar(tint * lerp(0.62, 1.0, s)).lerp(COLORS.hairTip, 0.35 * smoothstep(0.5, 1, s));
            cols.push(c.r, c.g, c.b);
          }
        }
        for (let k = 0; k < SEG; k++) {
          const a = base + k * 2;
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    parts.hair.add(geo, {
      color: (x, y, z, out, i) => out.setRGB(cols[i * 3], cols[i * 3 + 1], cols[i * 3 + 2]),
      skin: iHead,
    });
  }

  // --- Arms: undershirt sleeves, laced bracers, fingerless gloves, hands ---------------------
  // The arm's cross-section changes along its length: deltoid cap, biceps in front and
  // triceps behind, a narrower elbow with its point behind, the forearm full below the elbow
  // and flattening to the wrist.
  const SLEEVE = table([
    [0, 0.05],
    [0.05, 0.051],
    [0.13, 0.045],
    [0.21, 0.043],
    [0.27, 0.039],
    [0.3, 0.039],
    [0.36, 0.041],
    [0.45, 0.036],
    [0.55, 0.031],
  ]);
  const gd = (d, c, w) => Math.exp(-(((d - c) / w) ** 2));
  /** Arm surface radius at distance d below the shoulder top, angle a (0 front, outer = s pi/2). */
  const armR = (s, d, a) => {
    const outer = s * (Math.PI / 2);
    const r = SLEEVE(d, 1);
    const ca = Math.cos(a);
    let x = 0;
    x += 0.0065 * gd(d, 0.07, 0.05) * Math.max(0, Math.cos(a - outer * 0.8)); // deltoid
    x += 0.0055 * gd(d, 0.165, 0.05) * Math.max(0, ca) ** 1.5; // biceps
    x += 0.0045 * gd(d, 0.13, 0.06) * Math.max(0, -ca); // triceps
    x -= 0.0025 * gd(d, 0.285, 0.02); // elbow
    x += 0.0035 * gd(d, 0.3, 0.012) * Math.max(0, -ca) ** 3; // point of the elbow
    x += 0.0055 * gd(d, 0.35, 0.045) * Math.max(0, Math.cos(a - outer * 0.45)); // forearm
    // The forearm is deeper front to back than across; the upper arm a little wider across.
    const fore = smoothstep(0.28, 0.36, d);
    return ellR(a, r * lerp(0.97, 1.08, fore), r * lerp(1.03, 0.9, fore)) + x;
  };
  for (const s of [1, -1]) {
    const sx = s * 0.205;
    const top = Y.shoulder + 0.02;
    /** Arm axis at distance d below the shoulder top. Downward sweep: a = 0 front, pi/2 toward +x. */
    const armPath = (d0, d1) => (t, out) => {
      const d = d0 + (d1 - d0) * t;
      return out.set(sx + s * 0.004 * (d / 0.65), top - d, 0.01 * (d / 0.65));
    };
    const outer = s * (Math.PI / 2);
    // Undershirt sleeve, shoulder to wrist (under the bracer from mid-forearm).
    const sl1 = 0.53;
    const sleeve = sweep({
      rings: 44,
      radial: 24,
      path: armPath(0, sl1),
      radius: (t, a) => {
        const d = t * sl1;
        // Bunching at the inside of the elbow and soft folds down the upper arm.
        const elbow = 0.0016 * Math.sin(d * 380 + a) * Math.max(0, Math.cos(a)) ** 2 * smoothstep(0.24, 0.27, d) * smoothstep(0.33, 0.3, d);
        const folds = 0.0011 * Math.sin(3 * a + d * 14) * smoothstep(0.06, 0.12, d);
        return armR(s, d, a) + 0.0015 + elbow + folds;
      },
      capStart: true,
    });
    parts.cloth.add(sleeve, {
      color: (x, y, z, out) => out.copy(COLORS.shirt).multiplyScalar(0.94 + 0.06 * Math.sin(y * 60 + x * 40)),
      dirt: 0.08,
      skin: armW(s),
    });
    // Laced leather bracer, fitted to the forearm, lacing on the outer side.
    const b0 = 0.32;
    const b1 = 0.535;
    const bracerR = (d, a) => {
      const roll = 0.0012 * (Math.exp(-(((d - b0 - 0.003) / 0.004) ** 2)) + Math.exp(-(((d - b1 + 0.003) / 0.004) ** 2)));
      const da = angDist(a, outer);
      const slit = -0.0014 * smoothstep(0.16, 0.08, da) + 0.0009 * Math.exp(-(((da - 0.17) / 0.05) ** 2));
      return armR(s, d, a) + 0.0038 + roll + slit;
    };
    const bracer = sweep({ rings: 28, radial: 32, path: armPath(b0, b1), radius: (t, a) => bracerR(b0 + (b1 - b0) * t, a) });
    parts.leather.add(bracer, {
      color: (x, y, z, out) => {
        const d = top - y;
        const a = Math.atan2((x - sx) * s, -(z - 0.01 * (d / 0.65))) * s;
        out.copy(COLORS.bracer).multiplyScalar(0.92 + 0.1 * noise3(x * 9, y * 9, z * 9) * 0.5 + 0.05);
        const edge = Math.max(smoothstep(b0 + 0.01, b0, d), smoothstep(b1 - 0.01, b1, d));
        out.lerp(COLORS.jerkinEdge, 0.45 * edge);
        if (angDist(a, outer) < 0.1) out.copy(COLORS.shirt).multiplyScalar(0.75);
      },
      dirt: 0.15,
      skin: armW(s),
    });
    // Bracer edge stitching and the crossed lace.
    const ax = new THREE.Vector3();
    for (const dEdge of [b0 + 0.01, b1 - 0.01]) {
      stitchRun(
        parts.rope,
        (t, out, nOut) => {
          const a = t * TAU;
          armPath(dEdge, dEdge)(0, ax);
          const r = bracerR(dEdge, a);
          nOut.set(Math.sin(a), 0, -Math.cos(a));
          return out.set(ax.x + Math.sin(a) * r, ax.y, ax.z - Math.cos(a) * r);
        },
        0.25,
        { color: COLORS.thread, skin: armW(s) },
      );
    }
    for (const startOff of [0, 1]) {
      const p2 = [];
      for (let k = 0; k < 6; k++) {
        const d = b0 + 0.02 + k * 0.034;
        armPath(d, d)(0, ax);
        const a = outer + ((k + startOff) % 2 === 0 ? -0.2 : 0.2);
        const r = bracerR(d, a) + 0.0014;
        p2.push([ax.x + Math.sin(a) * r, ax.y, ax.z - Math.cos(a) * r]);
      }
      const lace = sweep({ rings: 40, radial: 5, path: curvePath(p2), radius: () => 0.0014 });
      parts.rope.add(lace, { color: COLORS.rope.clone().multiplyScalar(0.75), skin: armW(s), noAO: true });
    }
    // Fingerless glove: a soft cuff over the bracer's end, then the hand to the knuckles. The
    // hand is wide front to back (z, the frame normal) and thin across (x), with the thumb's
    // pad swelling at the front of the palm.
    const w0 = Y.shoulder - 0.36;
    const thumbA = -outer * 0.45;
    const glove = sweep({
      rings: 24,
      radial: 22,
      path: armPath(0.522, 0.633),
      radius: (t, a) => {
        const dAbs = 0.522 + t * (0.633 - 0.522);
        const d = dAbs - 0.36;
        const palm = smoothstep(0.17, 0.215, d);
        const wrist = SLEEVE(0.55, 1);
        const base = lerp(wrist * 1.04 + 0.0045, wrist * 0.95, smoothstep(0.165, 0.185, d));
        const rz = lerp(base, 0.04, palm) - 0.006 * smoothstep(0.255, 0.273, d);
        const rx = lerp(base * 0.85, 0.0165, palm);
        const cuff = 0.0035 * smoothstep(0.172, 0.165, d) + 0.0008 * Math.sin(5 * a) * smoothstep(0.172, 0.165, d);
        const knuckle = 0.0016 * Math.exp(-(((d - 0.262) / 0.005) ** 2)) * (0.6 + 0.4 * Math.cos(6 * a));
        const thenar = 0.007 * Math.exp(-(((d - 0.205) / 0.025) ** 2)) * Math.max(0, Math.cos(a - thumbA)) ** 2;
        return ellR(a, rz, rx) + cuff + knuckle + thenar;
      },
      capEnd: true,
    });
    parts.leather.add(glove, {
      color: (x, y, z, out) => out.copy(COLORS.glove).multiplyScalar(0.9 + 0.1 * Math.sin(y * 220 + x * 60)).lerp(COLORS.jerkinEdge, 0.4 * smoothstep(w0 - 0.255, w0 - 0.27, y)),
      dirt: 0.12,
      skin: armW(s),
    });
    // Fingers in a relaxed curl toward the palm (palm faces the body, -s x), with knuckles,
    // nails and small gaps between them; weighted from the wrist into the finger-curl bone.
    const w1 = Y.shoulder - 0.633;
    const knY = w1 + 0.004;
    const thumbW = (x, y) => blendW(iWr[s], iThumb[s], clamp((knY + 0.06 - y) / 0.026, 0, 1));
    const fingerDefs = [
      [-0.0275, 0.93, -0.02, 0.98],
      [-0.0092, 1.0, -0.005, 1.03],
      [0.0092, 0.96, 0.005, 1.0],
      [0.0262, 0.78, 0.015, 0.9],
    ];
    for (const [zk, len, splay, thick] of fingerDefs) {
      const pts = [];
      let px = sx + s * 0.003;
      let py = knY + 0.008;
      let pz = 0.008 + zk;
      // Rooted inside the glove (it began 8 mm below its edge: daylight showed between).
      const root = 0.022;
      pts.push([px, py + root, pz], [px, py, pz]);
      const segs = [
        [0.044 * len, 0.3],
        [0.027 * len, 0.75],
        [0.021 * len, 1.1],
      ];
      for (const [l, th] of segs) {
        px += -s * Math.sin(th) * l;
        py += -Math.cos(th) * l;
        pz += splay * l;
        pts.push([px, py, pz]);
      }
      // Joints at about 48% and 77% of the length below the knuckle.
      const share = root / (root + 0.092 * len);
      const frAt = (t) => thick * lerp(0.0083, 0.0062, t) * (1 + 0.09 * Math.exp(-(((t - 0.47) / 0.05) ** 2)) + 0.07 * Math.exp(-(((t - 0.76) / 0.045) ** 2)) - 0.04 * Math.exp(-(((t - 0.62) / 0.06) ** 2)));
      const fr = (t) => frAt(Math.max(0, (t - share) / (1 - share)));
      const fg = sweep({
        rings: 21,
        radial: 10,
        path: curvePath(pts),
        // Slightly flattened, fuller on the palm side.
        radius: (t, a) => ellR(a, fr(t) * 0.94, fr(t) * 1.04),
        capEnd: true,
      });
      const tipY = pts[4][1];
      parts.skin.add(fg, {
        color: (x, y, z, out) => {
          out.copy(COLORS.skin).multiplyScalar(0.92 - 0.1 * smoothstep(knY - 0.02, knY - 0.075, y));
          // Nail on the back of the last segment (the back of the hand faces outward, +s x).
          const onBack = (x - pts[4][0]) * s > -0.001;
          const nail = onBack ? smoothstep(tipY + 0.016, tipY + 0.008, y) * smoothstep(tipY - 0.004, tipY + 0.002, y) : 0;
          out.lerp(COLORS.nail, 0.7 * nail);
          // Creases at the joints.
          out.multiplyScalar(1 - 0.12 * Math.exp(-(((y - (pts[2][1] + pts[3][1]) * 0.5) / 0.002) ** 2)));
        },
        // Bent at the knuckle and at the middle joint.
        skin: (x, y) => {
          const mid = pts[2][1];
          if (y > mid + 0.008) blendW(iWr[s], iFing[s], clamp((knY + 0.006 - y) / 0.016, 0, 1));
          else blendW(iFing[s], iFingMid[s], clamp((mid + 0.006 - y) / 0.012, 0, 1));
        },
      });
    }
    // The thumb grows from the palm's pad at the front of the hand.
    const thumb = sweep({
      rings: 14,
      radial: 10,
      path: curvePath([
        [sx - s * 0.002, knY + 0.075, -0.016],
        [sx - s * 0.008, knY + 0.05, -0.034],
        [sx - s * 0.014, knY + 0.026, -0.046],
        [sx - s * 0.02, knY + 0.006, -0.049],
        [sx - s * 0.024, knY - 0.012, -0.045],
      ]),
      radius: (t) => lerp(0.0125, 0.0075, t) * (1 + 0.08 * Math.exp(-(((t - 0.62) / 0.06) ** 2))),
      capEnd: true,
    });
    parts.skin.add(thumb, {
      color: (x, y, z, out) => {
        out.copy(COLORS.skin).multiplyScalar(0.92);
        // The root is under the glove; a nail at the tip's back.
        out.lerp(COLORS.nail, 0.6 * smoothstep(knY + 0.0, knY - 0.008, y) * smoothstep(knY - 0.016, knY - 0.01, y));
      },
      skin: thumbW,
    });
  }

  // --- Boots (profile first: the trousers tuck into them) -----------------------------------
  const BOOT = table([
    [0.05, 0.053],
    [0.1, 0.048],
    [0.16, 0.049],
    [0.3, 0.06],
    [0.4, 0.056],
    [0.47, 0.058],
  ]);
  const BOOT_TOP = 0.476;
  // Body realism: calf, Achilles, ankle bones and slouch folds (body/forms.js); BOOT is kept for reference.
  const bootR = (y, a) => bootRadius(y, a);

  // --- Legs: fitted trousers with quilted knee patches, tucked into the boots ---------------
  for (const s of [1, -1]) {
    const lx = s * 0.095;
    const y0 = 0.965;
    const y1 = 0.36;
    const L = y0 - y1;
    const outer = s * (Math.PI / 2);
    const gd = (d, c, w) => Math.exp(-(((d - c) / w) ** 2));
    // A rounded patch over the knee.
    const patch = (d, a) => smoothstep(0.84, 0.62, Math.abs(a)) * smoothstep(0.37, 0.39, d) * smoothstep(0.468, 0.452, d);
    const quilt = (d, a, r) => {
      const q1 = (a * r + d) / 0.022;
      const q2 = (a * r - d) / 0.022;
      return Math.max(Math.pow(1 - Math.abs(Math.sin(Math.PI * q1)), 12), Math.pow(1 - Math.abs(Math.sin(Math.PI * q2)), 12));
    };
    const zAtB = (y) => 0.012 + 0.008 * smoothstep(0.18, 0.32, y);
    const legR = (d, a) => {
      let r = lerp(0.078, 0.057, smoothstep(0, 0.44, d));
      const ca = Math.cos(a);
      r += 0.005 * gd(d, 0.15, 0.09) * Math.max(0, Math.cos(a - outer)); // outer thigh
      r += 0.005 * gd(d, 0.25, 0.12) * Math.max(0, ca); // front of the thigh
      r += 0.004 * gd(d, 0.38, 0.04) * Math.max(0, Math.cos(a + outer * 0.6)); // inner, above the knee
      r += 0.003 * gd(d, 0.2, 0.1) * Math.max(0, -ca); // back of the thigh
      r += 0.005 * gd(d, 0.455, 0.028) * Math.max(0, ca) ** 2; // kneecap
      r -= 0.003 * gd(d, 0.46, 0.03) * Math.abs(Math.sin(a)); // narrower at the knee's sides
      const pe = patch(d, a);
      const lift = pe * (0.0014 - 0.0006 * quilt(d, a, r));
      // Soft folds behind the knee and along the thigh.
      const folds = 0.001 * Math.sin(d * 260) * Math.max(0, -ca) * gd(d, 0.47, 0.035) + 0.0009 * Math.sin(4 * a + d * 16) * smoothstep(0.08, 0.2, d) * smoothstep(0.4, 0.3, d);
      let R = ellR(a, r * 1.03, r * 0.97) + lift + folds;
      // Into the boot: a little blousing over its top, then inside the shaft.
      const y = y0 - d;
      const inBoot = smoothstep(BOOT_TOP + 0.006, BOOT_TOP - 0.008, y);
      R = lerp(R, bootR(y, a) - 0.004, inBoot) + 0.0035 * Math.exp(-(((y - BOOT_TOP - 0.008) / 0.009) ** 2));
      return R;
    };
    const leg = sweep({
      rings: 60,
      radial: 32,
      tAt: (u) => (u < 0.45 ? u * (0.58 / 0.45) : 0.58 + ((u - 0.45) / 0.55) * 0.42),
      // The axis bends back to the boot's axis below the knee.
      path: (t, out) => {
        const y = y0 - L * t;
        return out.set(lx, y, lerp(0, zAtB(y), smoothstep(BOOT_TOP + 0.04, BOOT_TOP - 0.01, y)));
      },
      radius: (t, a) => legR(t * L, a),
    });
    parts.cloth.add(leg, {
      color: (x, y, z, out) => {
        const d = y0 - y;
        const a = Math.atan2(x - lx, -z);
        const r = Math.hypot(x - lx, z);
        const pe = patch(d, a);
        out.copy(COLORS.trousers).multiplyScalar(0.93 + 0.07 * Math.sin(y * 40 + a * 4));
        if (pe > 0.02) {
          out.lerp(COLORS.patch, pe);
          out.multiplyScalar(1 - 0.2 * quilt(d, a, r) * pe);
          // Lighter stitched border.
          out.lerp(COLORS.thread, 0.3 * pe * (1 - smoothstep(0.1, 0.5, pe)));
        }
      },
      dirt: (x, y) => 0.45 * smoothstep(0.62, 0.44, y),
      skin: legW(s),
    });
  }

  // --- Boots: soft knee-high leather, wrapped at the ankle, dusty toes ---------------------
  for (const s of [1, -1]) {
    const bx = s * 0.095;
    const zH = FOOT.zH;
    const zT = FOOT.zT;
    const zAt = (y) => 0.012 + 0.008 * smoothstep(0.18, 0.32, y);
    // Foot: heel, a defined instep and a rounded toe with a little spring.
    const width = FOOT.width;
    const height = FOOT.height;
    const foot = sweep({
      rings: 28,
      radial: 22,
      path: (t, out) => out.set(bx + s * 0.006 * t, 0.014 + height(t) * 0.45 + 0.006 * smoothstep(0.82, 1, t), zH + (zT - zH) * t),
      normal: new THREE.Vector3(0, 1, 0),
      radius: (t, a) => {
        const ends = Math.sqrt(Math.max(0.02, 1 - (2 * t - 1) ** 8));
        const h = height(t) * 0.52;
        const w = width(t) * 0.5;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        const flat = c < 0 ? 1 - 0.35 * (-c) ** 3 : 1;
        const r = 1 / Math.pow(Math.pow(Math.abs(c) / h, 3) + Math.pow(Math.abs(sn) / w, 3), 1 / 3);
        // Vamp seam ridge across the instep.
        const seam = 0.0012 * Math.exp(-(((t - 0.55) / 0.012) ** 2)) * Math.max(0, c);
        return r * ends * flat + seam;
      },
      capStart: true,
      capEnd: true,
    });
    parts.leather.add(foot, {
      color: (x, y, z, out) => {
        out.copy(COLORS.boot).multiplyScalar(0.9 + 0.1 * Math.sin(z * 90 + y * 50));
        // Pale with dust at the toes and along the welt; a scuffed toe cap.
        out.lerp(COLORS.sandDust, 0.3 * smoothstep(-0.08, -0.18, z) + 0.12 * smoothstep(0.034, 0.016, y));
      },
      dirt: 0.28,
      skin: bootW(s),
    });
    // Sole with a heel block, and the welt stitched round it.
    const sole = sweep({
      rings: 18,
      radial: 12,
      path: (t, out) => out.set(bx + s * 0.006 * t, SOLE.y(t), zH + 0.004 + (zT - zH - 0.008) * t),
      normal: new THREE.Vector3(0, 1, 0),
      radius: (t, a) => {
        const ends = Math.sqrt(Math.max(0.02, 1 - (2 * t - 1) ** 8));
        return ellR(a, SOLE.half(t), width(t) * SOLE.widthK) * ends;
      },
      capStart: true,
      capEnd: true,
    });
    parts.leather.add(sole, { color: COLORS.sole, dirt: 0.3, skin: iAn[s] });
    stitchRun(
      parts.rope,
      (t, out, nOut) => {
        const a = t * TAU;
        // Round the foot's outline at the welt.
        const tt = 0.5 - 0.5 * Math.cos(a);
        const side = Math.sin(a) >= 0 ? 1 : -1;
        const zz = zH + (zT - zH) * tt;
        const half = width(tt) * 0.5 * Math.sqrt(Math.max(0.02, 1 - (2 * tt - 1) ** 8)) + 0.003;
        nOut.set(side, 0.2, 0).normalize();
        return out.set(bx + s * 0.006 * tt + side * half, 0.018, zz);
      },
      0.55,
      { color: COLORS.thread.clone().multiplyScalar(0.7), skin: bootW(s), pitch: 0.009 },
    );
    const shaft = sweep({
      rings: 28,
      radial: 26,
      path: (t, out) => {
        const y = shaftY(t, 0.05, BOOT_TOP);
        return out.set(bx, y, zAt(y));
      },
      radius: (t, a) => bootR(shaftY(t, 0.05, BOOT_TOP), a),
    });
    parts.leather.add(shaft, {
      color: (x, y, z, out) => out.copy(COLORS.boot).multiplyScalar(0.88 + 0.12 * Math.sin(y * 80 + x * 30)).lerp(COLORS.sandDust, 0.25 * smoothstep(0.2, 0.06, y)),
      dirt: (x, y) => 0.4 * smoothstep(0.3, 0.06, y),
      skin: bootW(s),
    });
    // Turned-down top: the shaft folded over itself, a rounded roll at the fold and the flap
    // flaring a little at its lower edge, its suede inside showing.
    const cuff = sweep({
      rings: 12,
      radial: 26,
      path: (t, out) => {
        const y = BOOT_TOP + 0.006 - 0.05 * t;
        return out.set(bx, y, zAt(y));
      },
      radius: (t, a) => bootR(BOOT_TOP - 0.05 * t, a) + 0.0042 + 0.0035 * smoothstep(0.55, 1, t) + 0.0012 * Math.sin(5 * a + 1) * t + 0.002 * Math.sin(Math.PI * Math.min(1, t * 4)) * (1 - t),
      capStart: true,
    });
    parts.leather.add(cuff, {
      color: (x, y, z, out) => out.copy(COLORS.boot).multiplyScalar(1.12).lerp(COLORS.jerkinEdge, 0.45 * smoothstep(BOOT_TOP - 0.02, BOOT_TOP + 0.004, y)),
      dirt: 0.1,
      skin: bootW(s),
    });
    // Back seam stitching.
    stitchRun(
      parts.rope,
      (t, out, nOut) => {
        const y = 0.07 + 0.34 * t;
        const r = bootR(y, Math.PI);
        nOut.set(0, 0, 1);
        return out.set(bx, y, zAt(y) + r);
      },
      0.34,
      { color: COLORS.thread.clone().multiplyScalar(0.8), skin: bootW(s) },
    );
    // Cloth strips wound diagonally round the ankle: two overlapping strips crossing over
    // the front of the ankle, each a thin band with its own frayed tone.
    for (const [k, turns, y0s, y1s, ph, lift] of [
      [0, 2.1, 0.07, 0.2, 0.3, 0.0028],
      [1, -1.6, 0.085, 0.19, 2.1, 0.0052],
    ]) {
      const W2 = 0.024;
      const strip = gridGeo(90, 3, (v, u, out) => {
        const t = v;
        const th = ph + s * turns * TAU * t;
        const y = lerp(y0s, y1s, t) + (u - 0.5) * W2 + 0.006 * Math.sin(th * 2 + k);
        const r = bootR(y, th) + lift + 0.0012 * Math.sin(t * 40 + u * 3);
        return out.set(bx + Math.sin(th) * r, y, zAt(y) - Math.cos(th) * r);
      });
      parts.cloth.add(strip, {
        color: (x, y, z, out) => out.copy(COLORS.bootWrap).multiplyScalar((k ? 0.92 : 1.02) * (0.9 + 0.1 * Math.sin(y * 300 + x * 80))),
        dirt: 0.35,
        twoSided: true,
        skin: bootW(s),
      });
    }
  }

  // --- Belt, sash band, pouches, tether coil -----------------------------------------------
  const BELT = { rx: 0.163, rz: 0.121, y: 0.995, half: 0.03 };
  /** Point on the belt's outer face at angle a and height y, with its outward normal and tangent. */
  const beltFrame = (a, y, out, nOut, tOut) => {
    out.set(Math.sin(a) * BELT.rx, y, -Math.cos(a) * BELT.rz);
    nOut.set(BELT.rz * Math.sin(a), 0, -BELT.rx * Math.cos(a)).normalize();
    // Right-handed frame (tangent, up, normal).
    if (tOut) tOut.set(nOut.z, 0, -nOut.x);
    return out;
  };
  {
    const belt = sweep({
      rings: 72,
      radial: 10,
      path: (t, out) => {
        const a = t * TAU;
        return out.set(Math.sin(a) * BELT.rx, BELT.y + 0.004 * Math.sin(a + 0.4), -Math.cos(a) * BELT.rz);
      },
      normal: new THREE.Vector3(0, 1, 0),
      radius: (t, a) => ellR(a, BELT.half, 0.0045),
    });
    parts.cloth.add(belt, {
      color: (x, y, z, out) => {
        const dy = Math.abs(y - BELT.y);
        out.copy(dy > 0.02 && dy < 0.026 ? COLORS.beltStripe : COLORS.belt).multiplyScalar(0.92 + 0.08 * Math.sin(Math.atan2(x, -z) * 90));
      },
      dirt: 0.08,
      skin: (x, y) => torsoW(y),
    });
    // Brass buckle a little right of centre, with the belt end through it.
    const bc = new THREE.Vector3();
    const bn = new THREE.Vector3();
    const bt = new THREE.Vector3();
    beltFrame(0.14, BELT.y, bc, bn, bt);
    const frameM = new THREE.Matrix4().makeBasis(bt, new THREE.Vector3(0, 1, 0), bn).setPosition(bc.addScaledVector(bn, 0.006));
    const buckle = sweep({
      rings: 40,
      radial: 6,
      path: (t, out) => {
        const a = t * TAU;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        const r = 1 / Math.pow(Math.abs(c / 0.026) ** 4 + Math.abs(sn / 0.029) ** 4, 0.25);
        return out.set(c * r, sn * r, 0);
      },
      normal: new THREE.Vector3(0, 0, 1),
      radius: () => 0.0036,
    });
    buckle.applyMatrix4(frameM);
    parts.brass.add(buckle, { color: (x, y, z, out) => out.copy(COLORS.brass).lerp(COLORS.tarnish, 0.35 + 0.3 * Math.sin(x * 500 + y * 300)), skin: (x, y) => torsoW(y) });
    const prong = sweep({ rings: 2, radial: 6, path: (t, out) => out.set(-0.024 + 0.03 * t, 0, 0.003), radius: () => 0.0022 });
    prong.applyMatrix4(frameM);
    parts.brass.add(prong, { color: COLORS.brass, skin: (x, y) => torsoW(y) });
    const tab = roundedBox(0.03, 0.022, 0.003, 4, 12, 8);
    tab.applyMatrix4(new THREE.Matrix4().makeTranslation(0.05, 0, 0.004).premultiply(frameM));
    parts.leather.add(tab, { color: COLORS.leather, skin: (x, y) => torsoW(y) });

    // Narrow crimson sash above the belt, knotted at the left hip.
    const SY = 1.046;
    const sash = sweep({
      rings: 64,
      radial: 8,
      path: (t, out) => {
        const a = t * TAU;
        return out.set(Math.sin(a) * 0.158, SY + 0.003 * Math.sin(2 * a + 1), -Math.cos(a) * 0.116);
      },
      normal: new THREE.Vector3(0, 1, 0),
      radius: (t, a) => ellR(a, 0.0165, 0.0055) + 0.0014 * Math.sin(a * 2 + t * 50),
    });
    parts.sash.add(sash, {
      color: (x, y, z, out) => {
        const f = Math.sin(Math.atan2(x, -z) * 14 + y * 90);
        out.copy(f > 0 ? COLORS.sash : COLORS.sashShadow).lerp(COLORS.sash, 0.6);
        if (f > 0.7) out.lerp(COLORS.sashLit, 0.45);
      },
      dirt: 0.08,
      skin: (x, y) => torsoW(y),
    });
    const knotA = -1.12;
    const knotC = new THREE.Vector3(Math.sin(knotA) * 0.166, SY - 0.004, -Math.cos(knotA) * 0.124);
    // A soft knot: a twisted bunch of cloth with folds, and a short second loop hanging from
    // it in front of the hip (the long tail is cloth, see cloth.js).
    const knotM = new THREE.Matrix4().makeRotationY(-knotA).setPosition(knotC);
    const knot = blob(0, 0, 0, 0.022, 0.018, 0.014, 18, 14, (d) => 0.0025 * Math.sin(d.x * 9 + d.y * 5) + 0.0015 * Math.sin(Math.atan2(d.y, d.x) * 5));
    knot.applyMatrix4(knotM);
    const sashCol = (x, y, z, out) => {
      const f = Math.sin(x * 400 + y * 300 + z * 200);
      out.copy(COLORS.sash).lerp(f > 0 ? COLORS.sashLit : COLORS.sashShadow, 0.25 * Math.abs(f));
    };
    parts.sash.add(knot, { color: sashCol, skin: iPelvis });
    // The loop: a flattened band along a teardrop hanging about 9 cm below the knot.
    const loopPath = (t, out) => {
      const a = t * TAU;
      return out.set(0.008 * Math.sin(a) + 0.004, -0.045 * (1 - Math.cos(a)) - 0.004, 0.022 * Math.sin(a) * (0.6 + 0.4 * Math.cos(a * 0.5)) - 0.006).applyMatrix4(knotM);
    };
    const loop = sweep({
      rings: 40,
      radial: 8,
      path: loopPath,
      normal: new THREE.Vector3(Math.cos(knotA), 0, Math.sin(knotA)),
      radius: (t, a) => ellR(a, 0.0035, 0.016 + 0.003 * Math.sin(t * TAU * 2)),
      loop: true,
    });
    parts.sash.add(loop, { color: sashCol, skin: iPelvis });

    // Two leather pouches with flaps and bone buttons.
    const pouch = (a, w, h, dpt) => {
      const c = new THREE.Vector3();
      const n = new THREE.Vector3();
      const t = new THREE.Vector3();
      beltFrame(a, BELT.y, c, n, t);
      const top = BELT.y + 0.018;
      const M = new THREE.Matrix4().makeBasis(t, new THREE.Vector3(0, 1, 0), n).setPosition(c.x + n.x * (0.006 + dpt * 0.5), top - h * 0.5, c.z + n.z * (0.006 + dpt * 0.5));
      const body = roundedBox(w * 0.5, h * 0.5, dpt * 0.5, 3.2, 22, 16);
      body.applyMatrix4(M);
      parts.leather.add(body, {
        color: (x, y, z, out) => out.copy(COLORS.leather).multiplyScalar(0.88 + 0.12 * noise3(x * 20, y * 20, z * 20) * 0.5 + 0.06),
        dirt: 0.35,
        skin: iPelvis,
      });
      const flap = roundedBox(w * 0.53, h * 0.24, 0.006, 3.2, 18, 10);
      flap.applyMatrix4(new THREE.Matrix4().makeTranslation(0, h * 0.27, dpt * 0.5 + 0.001).premultiply(M));
      parts.leather.add(flap, { color: COLORS.leather.clone().lerp(COLORS.jerkinEdge, 0.3), dirt: 0.25, skin: iPelvis });
      const btn = blob(0, 0, 0, 0.0075, 0.0055, 0.004, 10, 8);
      btn.applyMatrix4(new THREE.Matrix4().makeTranslation(0, h * 0.06, dpt * 0.5 + 0.007).premultiply(M));
      parts.bone.add(btn, { color: COLORS.bone, skin: iPelvis });
      stitchRun(
        parts.rope,
        (tt, out, nOut) => {
          const ang = tt * TAU;
          out.set(Math.cos(ang) * w * 0.47, Math.sin(ang) * h * 0.2 + h * 0.27, dpt * 0.5 + 0.0075).applyMatrix4(M);
          return nOut.copy(n);
        },
        (w + h) * 0.9,
        { color: COLORS.thread, skin: iPelvis },
      );
    };
    pouch(-2.25, 0.1, 0.11, 0.042);
    pouch(2.6, 0.09, 0.1, 0.038);

    // Coiled tether line hanging at the right hip, with its brass hook.
    {
      const a = 2.0;
      const c = new THREE.Vector3();
      const n = new THREE.Vector3();
      const t = new THREE.Vector3();
      beltFrame(a, 0.905, c, n, t);
      c.addScaledVector(n, 0.048);
      const UP = new THREE.Vector3(0, 1, 0);
      const Rc = 0.05;
      const turns = 4.3;
      const coil = sweep({
        rings: 150,
        radial: 6,
        path: (tt, out) => {
          const ph = tt * turns * TAU;
          const rr = Rc * (1 + 0.04 * Math.sin(3 * ph));
          return out
            .copy(c)
            .addScaledVector(UP, Math.cos(ph) * rr)
            .addScaledVector(t, Math.sin(ph) * rr * 0.92)
            .addScaledVector(n, -0.012 + 0.024 * tt);
        },
        radius: (tt, aa) => 0.0055 + 0.0006 * Math.sin(3 * aa + tt * turns * 40),
      });
      parts.rope.add(coil, {
        color: (x, y, z, out, i) => {
          const tt = Math.floor(i / 7) / 149;
          out.copy(COLORS.rope).multiplyScalar(0.85 + 0.15 * Math.sin(tt * turns * 40 + x * 200));
        },
        dirt: 0.2,
        skin: iPelvis,
      });
      // Hanger from the belt and the hook below the coil.
      const hanger = sweep({
        rings: 6,
        radial: 6,
        path: curvePath([
          [c.x - n.x * 0.022, BELT.y - 0.01, c.z - n.z * 0.022],
          [c.x - n.x * 0.01, c.y + Rc + 0.01, c.z - n.z * 0.01],
          [c.x, c.y + Rc - 0.004, c.z],
        ]),
        normal: n,
        radius: (tt, aa) => ellR(aa, 0.009, 0.002),
      });
      parts.leather.add(hanger, { color: COLORS.leather, skin: iPelvis });
      const s0 = c.clone().addScaledVector(UP, -Rc - 0.006).addScaledVector(n, 0.014);
      const pt = (du, dt) => [s0.x + UP.x * du + t.x * dt, s0.y + UP.y * du + t.y * dt, s0.z + UP.z * du + t.z * dt];
      const hook = sweep({
        rings: 26,
        radial: 7,
        path: curvePath([pt(0, 0), pt(-0.018, 0.002), pt(-0.036, 0.008), pt(-0.042, 0.02), pt(-0.034, 0.03), pt(-0.022, 0.03)]),
        radius: (tt) => lerp(0.0038, 0.0026, tt),
        capStart: true,
        capEnd: true,
      });
      parts.brass.add(hook, { color: (x, y, z, out) => out.copy(COLORS.brass).lerp(COLORS.tarnish, 0.3 + 0.3 * Math.sin(y * 600)), skin: iPelvis });
      const eye = new THREE.TorusGeometry(0.006, 0.0018, 6, 12);
      eye.applyMatrix4(new THREE.Matrix4().makeBasis(t, UP, n).setPosition(s0.x + UP.x * 0.004, s0.y + 0.004, s0.z));
      parts.brass.add(eye, { color: COLORS.brass, skin: iPelvis });
    }
  }

  // --- Cowl: bunched soft cloth at the neck (down), hood with face wrap (storm) --------------
  {
    // Two loose turns of soft cloth, the lower one lying out over the yoke and slumping at
    // the front, the upper one closer round the neck (v2/face hook: 25 mm lower, under the chin).
    const turns = [
      { y: 1.486, drop: 0.022, rx: 0.104, rxf: 0.018, rz: 0.094, rzf: 0.026, h: 0.027, w: 0.021, ph: 0.6, k: 7 },
      { y: 1.518, drop: 0.03, rx: 0.084, rxf: 0.01, rz: 0.079, rzf: 0.02, h: 0.022, w: 0.018, ph: 2.3, k: 5 },
    ];
    for (const T of turns) {
      const cowl = sweep({
        rings: 80,
        radial: 14,
        path: (t, out) => {
          const a = t * TAU;
          const f = 0.5 + 0.5 * Math.cos(a);
          const sag = 0.008 * Math.sin(2 * a + T.ph);
          return out.set(Math.sin(a) * (T.rx + T.rxf * f), T.y - T.drop * f + sag, 0.006 - Math.cos(a) * (T.rz + T.rzf * f));
        },
        normal: new THREE.Vector3(0, 1, 0),
        radius: (t, a) => {
          const f = 0.5 + 0.5 * Math.cos(t * TAU);
          const bunch = 1 + 0.2 * Math.sin(T.k * TAU * t + T.ph) + 0.1 * Math.sin(13 * TAU * t + 1.2 * a + T.ph);
          // Flattened cross-section with a crease along the top (cloth folded over itself).
          const crease = -0.004 * Math.exp(-(((a - Math.PI * 0.5) / 0.35) ** 2));
          return ellR(a, T.h * (1 + 0.25 * f), T.w) * bunch + crease + 0.0025 * Math.sin(3 * a + 9 * TAU * t);
        },
        loop: true,
      });
      parts.cowl.add(cowl, {
        color: (x, y, z, out) => out.copy(COLORS.cowl).multiplyScalar(0.88 + 0.14 * Math.sin(Math.atan2(x, -z) * 7 + y * 60 + T.ph)),
        dirt: 0.1,
        twoSided: true,
        skin: (x, y) => blendW(iChest, iNeck, clamp((y - 1.5) / 0.08, 0, 1) * 0.6),
      });
    }

    // Hood raised over the head (storm): draped over the skull with a soft peak at the back
    // of the crown, folds gathering at the neck, its lower edge tucked inside the cloak collar.
    // Body realism: a cone from the occiput to the yoke, nape pouch and folds (body/forms.js).
    const keys = HOOD_KEYS;
    const at = (v, k) => {
      for (let i = 0; i < keys.length - 1; i++) {
        if (v <= keys[i + 1][0]) {
          const t = (v - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
          return lerp(keys[i][k], keys[i + 1][k], t * t * (3 - 2 * t));
        }
      }
      return keys[keys.length - 1][k];
    };
    const hood = gridGeo(30, 56, (v, u, out) => {
      const vv = v * 0.88;
      const gap = at(vv, 5);
      const a = gap + (TAU - 2 * gap) * u;
      let rr = ellR(a, at(vv, 3), at(vv, 2));
      // Loose drape over the skull, and folds radiating into the neck.
      rr += 0.004 * Math.sin(9 * a + vv * 9) * smoothstep(0.15, 0.4, vv) * smoothstep(0.75, 0.55, vv);
      rr += (0.006 * Math.sin(7 * a + 1.3) + 0.004 * Math.sin(12 * a + 0.4)) * smoothstep(0.58, 0.8, vv);
      rr += hoodRelief(a, vv);
      // The face opening's edge rolls outward a little.
      const edge = Math.min(u, 1 - u);
      rr += 0.004 * (1 - smoothstep(0.0, 0.05, edge)) * smoothstep(0.25, 0.4, vv) * smoothstep(0.7, 0.6, vv);
      return out.set(Math.sin(a) * rr, at(vv, 1), at(vv, 4) - Math.cos(a) * rr);
    });
    parts.hood.add(hood, {
      color: (x, y, z, out) => out.copy(COLORS.cowl).multiplyScalar(0.92 + 0.08 * Math.sin(y * 50 + x * 30)),
      dirt: 0.08,
      twoSided: true,
      noAO: true,
      skin: (x, y) => {
        if (y > 1.58) setW(iHead, 1);
        else if (y > 1.52) blendW(iNeck, iHead, (y - 1.52) / 0.06);
        else blendW(iChest, iNeck, clamp((y - 1.49) / 0.03, 0, 1));
      },
    });
    // Face wrap: wound round the lower face from below the nose's bridge to under the jaw,
    // following the jaw, with diagonal creases where it is drawn tight.
    const wrapG = gridGeo(16, 40, (v, u, out) => {
      const a = -1.3 + 2.6 * u;
      const side = smoothstep(0.5, 1.2, Math.abs(a));
      const y = lerp(1.612 + 0.018 * side, 1.505 + 0.012 * side, v);
      const Yf = y - HC.y;
      // Over the nose, then in under the chin.
      const prof = 0.123 - 0.012 * smoothstep(-0.07, -0.12, Yf) + 0.006 * Math.exp(-(((Yf + 0.03) / 0.015) ** 2));
      const fold = 0.0035 * Math.sin(v * 13 + a * 3.2) + 0.0025 * Math.sin(a * 11 - v * 7) + 0.002 * Math.sin(a * 23 + v * 3);
      const rz = prof + fold - 0.032 * side;
      const rx = 0.092 + 0.5 * fold - 0.012 * smoothstep(-0.06, -0.11, Yf);
      return out.set(Math.sin(a) * rx, y, -0.005 - Math.cos(a) * rz);
    });
    parts.hood.add(wrapG, {
      color: (x, y, z, out) => out.copy(COLORS.wrap).multiplyScalar(0.9 + 0.1 * Math.sin(y * 160 + x * 30)),
      dirt: 0.1,
      noAO: true,
      twoSided: true,
      skin: iHead,
    });
  }

  // --- Goggles: brass rims on a leather strap; on the forehead, or over the eyes -----------
  {
    /**
     * @param {THREE.Matrix4} M frame: origin between the lenses, -Z out of the lenses
     * @param {number} boneI
     * @param {(t: number, out: THREE.Vector3) => THREE.Vector3} bandPath strap round the head
     * @param {boolean} occluder whether this copy takes part in the AO bake
     */
    const goggles = (M, boneI, bandPath, occluder) => {
      for (const s of [1, -1]) {
        const m = new THREE.Matrix4().makeRotationY(-s * 0.33).setPosition(s * 0.032, 0, 0).premultiply(M); // v2/face hook: cups toe in to seat on the orbits
        const rim = new THREE.TorusGeometry(0.0168, 0.0034, 8, 28);
        rim.scale(1.28, 1, 1);
        rim.applyMatrix4(m);
        parts.brass.add(rim, {
          color: (x, y, z, out) => out.copy(COLORS.brass).lerp(COLORS.tarnish, 0.4 + 0.35 * Math.sin(x * 400 + y * 300)),
          noAO: !occluder,
          skin: boneI,
        });
        const cup = new THREE.CylinderGeometry(0.0168, 0.0148, 0.016, 24, 1, true);
        cup.rotateX(Math.PI / 2);
        cup.scale(1.28, 1, 1);
        cup.translate(0, 0, 0.008);
        cup.applyMatrix4(m);
        parts.leather.add(cup, { color: COLORS.leather.clone().multiplyScalar(0.75), noAO: !occluder, skin: boneI });
        const lensG = new THREE.CircleGeometry(0.0158, 24);
        lensG.scale(1.28, 1, 1);
        lensG.rotateY(Math.PI);
        lensG.translate(0, 0, 0.001);
        lensG.applyMatrix4(m);
        parts.lens.add(lensG, { color: hex(0xffffff), noAO: !occluder, skin: boneI });
      }
      const bridge = sweep({
        rings: 6,
        radial: 6,
        path: curvePath([[-0.012, 0.002, -0.004], [0, 0.006, -0.008], [0.012, 0.002, -0.004]]),
        radius: () => 0.0028,
      });
      bridge.applyMatrix4(M);
      parts.brass.add(bridge, { color: COLORS.brass, noAO: !occluder, skin: boneI });
      const band = sweep({ rings: 44, radial: 8, path: bandPath, normal: new THREE.Vector3(0, 1, 0), radius: (t, a) => ellR(a, 0.0065, 0.0009) }); // v2/face hook: a flat band
      parts.leather.add(band, { color: COLORS.leather, noAO: !occluder, skin: boneI });
    };
    // v2/face hook: at rest the goggles hang at the throat, the strap round the neck under the hair.
    const browM = new THREE.Matrix4().makeRotationX(-0.12).scale(new THREE.Vector3(1.25, 1.25, 1.25)).setPosition(0, 1.435, -0.178);
    goggles(
      browM,
      iGogBrow,
      (t, out, a = lerp(0.72, TAU - 0.72, t), w = 0.5 - 0.5 * Math.cos(a)) => out.set(Math.sin(a) * 0.1, 1.437 + 0.095 * w, -0.005 - Math.cos(a) * (0.215 - 0.13 * w)),
      true,
    );
    // Over the eyes (riding, storms).
    const eyeP = wornGoggleOrigin(); // v2/face hook: cups on the new head's orbits, strap under the hair
    const eyesM = new THREE.Matrix4().makeRotationX(0.05).setPosition(eyeP.x, eyeP.y, eyeP.z);
    goggles(eyesM, iGogEyes, wornStrapPath, false);
  }

  // --- The cloak: a rigid yoke over the shoulders; below it, simulated cloth ----------------
  // Fastened at the left shoulder with a bone toggle, open at the front, falling to
  // mid-calf. The yoke (top) is skinned; its lower edge is the pin line of the verlet cloak.
  const YOKE = table([
    [1.18, 0.262, 0.128, 0.01],
    [1.28, 0.27, 0.128, 0.006],
    [1.36, 0.276, 0.132, 0.006],
    [1.42, 0.27, 0.128, 0.006],
    [1.46, 0.245, 0.118, 0.006],
    [1.49, 0.2, 0.102, 0.006],
    [1.515, 0.14, 0.088, 0.006],
    [1.535, 0.098, 0.078, 0.006],
  ]);
  const CLOAK = { aTop: 0.72, aPin: 1.85, yBack: 1.22, ySide: 1.365, hemY: 0.4, flare: 0.055 };
  /** Angle of yoke point (u, v): u runs from the right front edge round the back to the left. */
  const cloakA = (u, v) => {
    const a0 = lerp(CLOAK.aTop, CLOAK.aPin, Math.pow(v, 0.8));
    return lerp(a0, TAU - a0, u);
  };
  const yokeTopY = (a) => 1.535 - 0.03 * (0.5 + 0.5 * Math.cos(a));
  const yokePinY = (a) => {
    const t = clamp(Math.abs(a - Math.PI) / (Math.PI - CLOAK.aPin), 0, 1);
    return lerp(CLOAK.yBack, CLOAK.ySide, smoothstep(0.5, 1, t));
  };
  const yokePoint = (u, v, lift, out) => {
    const a = cloakA(u, v);
    const y = lerp(yokeTopY(a), yokePinY(a), v);
    const rx = YOKE(y, 1);
    const rz = YOKE(y, 2);
    const zc = YOKE(y, 3);
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    let nx = rz * sa;
    let nz = -rx * ca;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    // Soft folds in the drape over the shoulders and down the back.
    const l = (0.006 * Math.sin(5 * a + 0.5) + 0.0025 * Math.sin(11 * a + 1.3)) * Math.pow(v, 1.4) + lift;
    return out.set(rx * sa + nx * l, y + 0.006 * l, zc - rz * ca + nz * l);
  };
  /** Skin weights of the yoke: the torso below the shoulders, following the deltoids a little. */
  const yokeW = (x, y) => {
    torsoW(Math.min(y, 1.44));
    const k = 0.4 * smoothstep(0.17, 0.26, Math.abs(x)) * smoothstep(1.48, 1.38, y);
    if (k > 0) addW(iSh[x > 0 ? 1 : -1], k);
  };
  /** Sun-faded on the shoulders, darker in the folds lower down, blotchy with wear. */
  const cloakColor = (v, u, x, y, z, out) => {
    out.copy(COLORS.cloak);
    out.lerp(COLORS.cloakSun, 0.25 * (1 - v) * (1 - v) * smoothstep(1.0, 1.5, y));
    out.lerp(COLORS.cloakFold, 0.3 * smoothstep(1.2, 0.5, y));
    out.multiplyScalar(0.92 + 0.1 * (noise3(x * 2.5, y * 3.1, z * 2.5) * 0.5 + 0.5));
    return out;
  };
  {
    // The yoke is the top rows of the simulated cloak (pinned to skinned anchors, see
    // pinInfo), so yoke and cloak are one surface with one shading. Its rest shape still
    // occludes the body for the AO bake.
    const yoke = gridGeo(16, 72, (v, u, out) => yokePoint(u, v, 0, out));
    occluderParts.add(yoke, { color: COLORS.cloak, twoSided: true, skin: yokeW });
    // Shoulder seams in teal thread, echoing the Waker's seams.
    const p = new THREE.Vector3();
    const q = new THREE.Vector3();
    const qq = new THREE.Vector3();
    for (const s of [1, -1]) {
      // Along the top of the shoulder (constant angle), from the neckline toward the arm.
      const aS = s > 0 ? 1.5 : TAU - 1.5;
      const seamAt = (t, out, nOut) => {
        const v = lerp(0.02, 0.55, t);
        const a0 = lerp(CLOAK.aTop, CLOAK.aPin, Math.pow(v, 0.8));
        const u = (aS - a0) / (TAU - 2 * a0);
        yokePoint(u, v, 0.01, qq);
        yokePoint(u, v, 0, out);
        if (nOut) nOut.subVectors(qq, out).normalize();
        return out;
      };
      const welt = sweep({ rings: 26, radial: 5, path: (t, out) => seamAt(t, out, q).addScaledVector(q, 0.0024), radius: () => 0.0019 });
      parts.cloak.add(welt, { color: (x, y, z, out) => cloakColor(0, 0.5, x, y, z, out).multiplyScalar(0.92), skin: yokeW });
      seamAt(0, p, null);
      for (const side of [-1, 1]) {
        stitchRun(
          parts.cloak,
          (t, out, nOut) => {
            seamAt(t, out, nOut);
            seamAt(Math.min(1, t + 0.02), q, null);
            const tan = q.sub(out).normalize();
            return out.addScaledVector(tan.cross(nOut).normalize(), side * 0.0042);
          },
          0.2,
          { color: COLORS.teal, skin: yokeW, width: 0.0018, pitch: 0.008, lift: 0.0034 },
        );
      }
    }
    // Bone toggle and its loop at the left shoulder front.
    const tp = yokePoint(1, 0.28, 0.006, new THREE.Vector3());
    const tq = yokePoint(1, 0.32, 0.006, new THREE.Vector3());
    const tAxis = tq.clone().sub(tp).normalize();
    const toggle = sweep({
      rings: 10,
      radial: 10,
      path: (t, out) => out.copy(tp).addScaledVector(tAxis, (t - 0.5) * 0.042),
      radius: (t) => 0.0062 * (1 - 0.35 * Math.pow(2 * t - 1, 2)),
      capStart: true,
      capEnd: true,
    });
    parts.bone.add(toggle, { color: (x, y, z, out) => out.copy(COLORS.bone).multiplyScalar(0.92 + 0.1 * Math.sin(x * 900)), skin: yokeW });
    const loopN = yokePoint(1, 0.3, 0.02, new THREE.Vector3()).sub(yokePoint(1, 0.3, 0, new THREE.Vector3())).normalize();
    const loop = sweep({
      rings: 16,
      radial: 6,
      path: curvePath([
        [tp.x - loopN.x * 0.002 - 0.012, tp.y + 0.008, tp.z],
        [tp.x + loopN.x * 0.008, tp.y + 0.012, tp.z + loopN.z * 0.008],
        [tp.x + loopN.x * 0.01, tp.y - 0.008, tp.z + loopN.z * 0.01],
        [tp.x - loopN.x * 0.002 + 0.006, tp.y - 0.014, tp.z],
      ]),
      radius: () => 0.0022,
    });
    parts.rope.add(loop, { color: COLORS.leather.clone().multiplyScalar(1.2), skin: yokeW });
  }

  /** Horn and strap for cape/slung.js: the horn's line and the strap's carried rings. */
  const slung = { line: [], strap: [] };
  // --- The bone horn, slung across the back on a braided strap ---------------------------------
  // Smooth polished bone with growth bands, a strong taper, a carved mouthpiece and two brass
  // bands. It lies across the upper back on the yoke like a crescent: the mouthpiece at the
  // back of the right shoulder (well clear of the collar), the bell low on the left.
  {
    const radius = (t) => 0.0085 + 0.022 * Math.pow(t, 1.7) + 0.013 * Math.pow(smoothstep(0.84, 1, t), 2);
    const build = (m, skin, occluder) => {
      const geo = sweep({ rings: 40, radial: 16, path: hornPoint, normal: new THREE.Vector3(0, 0, 1), radius: (t) => radius(t) });
      geo.applyMatrix4(m);
      parts.bone.add(geo, {
        noAO: !occluder,
        color: (x, y, z, out, i) => {
          const t = Math.floor(i / 17) / 39;
          // Darker, aged tip; growth bands along the horn; a lighter, worn bell rim.
          out.copy(COLORS.boneTip).lerp(COLORS.bone, smoothstep(0.0, 0.45, t));
          out.multiplyScalar(0.93 + 0.07 * Math.sin(t * 70 + 1.3 * Math.sin(t * 13)));
          out.lerp(COLORS.boneTip, 0.35 * smoothstep(0.95, 1, t));
        },
        skin,
      });
      // Carved mouthpiece: a cup with a lip, in bone.
      const p0 = hornPoint(0, new THREE.Vector3());
      const t0 = hornPoint(0.01, new THREE.Vector3()).sub(p0).normalize();
      const cupQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), t0);
      const cup = sweep({
        rings: 8,
        radial: 14,
        path: (t, out) => out.set(0, -0.016 + 0.018 * t, 0),
        radius: (t) => 0.0088 + 0.003 * Math.sin(Math.PI * t) - 0.0012 * smoothstep(0.7, 1, t),
        capStart: true,
      });
      cup.applyMatrix4(new THREE.Matrix4().compose(p0, cupQ, new THREE.Vector3(1, 1, 1)));
      cup.applyMatrix4(m);
      parts.bone.add(cup, { noAO: !occluder, color: COLORS.bone.clone().multiplyScalar(0.92), skin });
      for (const tb of [0.1, 0.88]) {
        const p = hornPoint(tb, new THREE.Vector3());
        const tang = hornPoint(tb + 0.01, new THREE.Vector3()).sub(p).normalize();
        const band = sweep({
          rings: 3,
          radial: 20,
          path: (t, out) => out.set(0, (t - 0.5) * 0.012, 0),
          radius: () => radius(tb) + 0.0016,
          capStart: false,
        });
        band.applyMatrix4(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tang), new THREE.Vector3(1, 1, 1)));
        band.applyMatrix4(m);
        parts.brass.add(band, { color: (x, y, z, out) => out.copy(COLORS.brass).lerp(COLORS.tarnish, 0.4 + 0.3 * Math.sin(x * 300 + z * 200)), noAO: !occluder, skin });
      }
    };
    const chord = hornPoint(1, new THREE.Vector3());
    const packM = new THREE.Matrix4().fromArray(arcFrame({ x: 0.16, y: 1.452, z: 0.088 }, { x: 0.0, y: 1.31, z: 0.165 }, { x: -0.2, y: 1.3, z: 0.15 }, chord));
    build(packM, iHornPack, true);
    for (const t of [0, 0.08, 0.18, 0.3, 0.42, 0.55, 0.68, 0.8, 0.9, 1]) {
      const p = hornPoint(t, new THREE.Vector3()).applyMatrix4(packM).applyMatrix4(skeleton.boneInverses[iChest]);
      slung.line.push({ p, r: radius(t) });
    }
    // The hand copy lives in the hornHand bone's own frame (rest: at the right wrist);
    // the animation places that bone so the mouthpiece meets the lips.
    build(new THREE.Matrix4().makeTranslation(0.205, Y.shoulder - 0.55, 0.01), iHornHand, false);
    // Flat braided leather strap: from the mouthpiece band over the right shoulder point, in
    // a sling across the chest, over the left shoulder point and down the back to the bell.
    const A = hornPoint(0.1, new THREE.Vector3()).applyMatrix4(packM);
    const Bp = hornPoint(0.88, new THREE.Vector3()).applyMatrix4(packM);
    const strapPts = [
      [A.x, A.y + 0.006, A.z],
      [0.178, 1.5, 0.03],
      [0.168, 1.47, -0.07],
      [0.13, 1.4, -0.13],
      [0.05, 1.335, -0.142],
      [-0.06, 1.325, -0.142],
      [-0.145, 1.38, -0.13],
      [-0.18, 1.46, -0.08],
      [-0.185, 1.5, 0.02],
      [-0.205, 1.42, 0.12],
      [Bp.x, Bp.y + 0.006, Bp.z],
    ];
    const strapCurve = new THREE.CatmullRomCurve3(strapPts.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
    const sLen = strapCurve.getLength();
    const RINGS = STRAP_RINGS;
    const frames = [];
    const T = new THREE.Vector3();
    for (let i = 0; i < RINGS; i++) {
      const t = i / (RINGS - 1);
      const c = strapCurve.getPointAt(t);
      strapCurve.getTangentAt(t, T);
      // Outward from the body (up over the shoulders, forward on the chest).
      const n = new THREE.Vector3(c.x, c.y - clamp(c.y, 1.15, 1.42), c.z + 0.005).normalize();
      const b = new THREE.Vector3().crossVectors(T, n).normalize();
      n.crossVectors(b, T).normalize();
      frames.push({ c, n, b });
    }
    const HW = 0.0095;
    const HT = 0.0022;
    const strap = gridGeo(
      RINGS,
      17,
      (v, u, out) => {
        const F = frames[Math.round(v * (RINGS - 1))];
        const a = u * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const xb = HW * Math.sign(ca) * Math.pow(Math.abs(ca), 0.35);
        const xn = HT * Math.sign(sa) * Math.pow(Math.abs(sa), 0.35);
        return out.copy(F.c).addScaledVector(F.b, xb).addScaledVector(F.n, xn + 0.0035);
      },
      true,
    );
    parts.leather.add(strap, {
      color: (x, y, z, out, i) => {
        const v = Math.floor(i / 17) / (RINGS - 1);
        const u = (i % 17) / 16;
        const across = Math.abs(Math.cos(u * TAU));
        // A flat plait: chevrons of two tones along the strap.
        const ph = Math.sin(((v * sLen) / 0.014) * TAU + across * 5);
        out.copy(ph > 0 ? COLORS.braidB : COLORS.braidA).multiplyScalar(0.85 + 0.15 * across);
      },
      skin: (x, y, z, i) => {
        const q = Math.floor(i / 17);
        let k = -1;
        while (k < STRAP_BONES.length - 2 && STRAP_BONES[k + 1] <= q) k++;
        if (k < 0) return yokeW(x, y);
        const [a, b] = [STRAP_BONES[k], STRAP_BONES[k + 1]];
        setW(iStrap.get(a), (b - q) / (b - a), iStrap.get(b), (q - a) / (b - a));
      },
    });
    for (const q of STRAP_BONES) {
      const c = frames[q].c.clone().addScaledVector(frames[q].n, 0.0035); // the middle of the plait
      W.i[3] = 0;
      W.w[3] = 0;
      yokeW(c.x, c.y);
      const entries = [];
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        if (W.w[k] <= 1e-4) continue;
        entries.push({ b: bones[W.i[k]], w: W.w[k], local: c.clone().applyMatrix4(skeleton.boneInverses[W.i[k]]) });
        sum += W.w[k];
      }
      for (const e of entries) e.w /= sum;
      // Fastened to the bell, going over to the body within a hand's width; the first ring is
      // where the strap still lies on the chest.
      const inner = q === STRAP_BONES[0];
      const fromEnd = STRAP_RINGS - 1 - q;
      // Out of the cloth: round the line through both shoulders (up on top, back behind it).
      const out = new THREE.Vector3(0, Math.max(c.z > 0 ? 0 : -1, c.y - 1.4), c.z).normalize();
      slung.strap.push({ bone: bones[iStrap.get(q)], rest: c.clone().applyMatrix4(skeleton.boneInverses[iChest]), out, tie: inner ? -1 : 1 - smoothstep(0, 14, fromEnd), entries });
    }
  }

  // --- Handhold rope (riding) and the saddle ring it is tied to ---------------------------
  for (const s of [1, -1]) {
    const strand = sweep({
      rings: 10,
      radial: 6,
      path: (t, out) => out.set(0, t, 0),
      radius: (t, a) => 0.0075 + 0.0012 * Math.sin(a * 3 + t * 90),
      normal: new THREE.Vector3(0, 0, 1),
    });
    strand.translate(B[`rope${s > 0 ? 'R' : 'L'}`].position.x, ROPE_ANCHOR.y, ROPE_ANCHOR.z);
    parts.rope.add(strand, { color: (x, y, z, out) => out.copy(hex(0xc9b994)).multiplyScalar(0.85 + 0.15 * Math.sin(y * 140)), noAO: true, skin: iRope[s] });
  }

  // --- Cloak pins: rest positions and skin weights of the simulated cloak's yoke rows -------
  const pinCache = new Map();
  /**
   * Pinned rows of the cloak: row r of `rows` (0 the neckline, rows - 1 the pin line where
   * the cloak starts to hang), column c of `cols`, skinned like the yoke.
   * @returns {{ rest: THREE.Vector3, entries: { b: THREE.Bone, w: number, local: THREE.Vector3 }[] }[][]}
   */
  const pinInfo = (cols, rows = 1) => {
    const key = `${cols}:${rows}`;
    let info = pinCache.get(key);
    if (info) return info;
    info = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const rest = yokePoint(c / (cols - 1), rows > 1 ? r / (rows - 1) : 1, 0, new THREE.Vector3());
        W.i[3] = 0;
        W.w[3] = 0;
        yokeW(rest.x, rest.y);
        const entries = [];
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          if (W.w[k] > 1e-4) {
            entries.push({ b: bones[W.i[k]], w: W.w[k], local: rest.clone().applyMatrix4(skeleton.boneInverses[W.i[k]]) });
            sum += W.w[k];
          }
        }
        for (const e of entries) e.w /= sum;
        row.push({ rest, entries });
      }
      info.push(row);
    }
    pinCache.set(key, info);
    return info;
  };
  /** Hem length variation along the cloak (uneven, worn hem), metres. */
  const hemJitter = (u) => hemJitterBand(u);
  /** Rest point (rig space) of cloak particle (c, r) on a cols x rows grid, hanging from the pin line (r = 0). */
  const cloakRestRig = (c, r, cols, rows, out) => {
    const u = c / (cols - 1);
    const pin = pinInfo(cols)[0][c].rest;
    const v = r / (rows - 1);
    const zc = YOKE(pin.y, 3);
    let ox = pin.x;
    let oz = pin.z - zc;
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol;
    oz /= ol;
    const L = pin.y - (CLOAK.hemY + hemJitter(u));
    // A light A-line flare toward the hem; the folds are the render's relief.
    const fl = CLOAK.flare * Math.pow(v, 0.9);
    return out.set(pin.x + ox * fl, pin.y - L * v, pin.z + oz * fl);
  };

  // --- Baked ambient occlusion -----------------------------------------------------------
  // The cloak is simulated, so its yoke and rest shell are added as occluders.
  {
    const shell = [];
    const q = new THREE.Vector3();
    for (let r = 1; r <= 22; r++) {
      for (let c = r % 2; c < 60; c += 2) shell.push(cloakRestRig(Math.round((c / 59) * 29), r, 30, 23, q).clone());
    }
    // Hair cards and the storm hood are not occluders for the body.
    bakeAO(Object.values(parts), shell, [occluderParts]);
  }

  // --- Build skinned meshes --------------------------------------------------------------
  const meshes = [];
  /** @type {Record<string, THREE.SkinnedMesh>} */
  const meshOf = {};
  for (const key of Object.keys(parts)) {
    const mesh = parts[key].build(mats[key], skeleton, key === 'cloak');
    if (mesh) {
      mesh.name = `caller-${key}`;
      rig.add(mesh);
      meshes.push(mesh);
      meshOf[key] = mesh;
    }
  }
  meshOf.hood.visible = false;
  // Reduced copies for the shadow passes and the far view (scale/perf, end of this file).
  const riderLod = createRiderLod(meshOf, rig, skeleton);
  head?.attach(rig);

  // --- Sockets for the cloth and outside readers --------------------------------------------
  const socket = (parent, x, y, z) => {
    const o = new THREE.Object3D();
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  // 20 sockets in a ring round the hips at hip height (the old contract: creature and ride
  // code may index hemRing[0..19]); index 0 straight ahead, then toward the right.
  const hemRing = [];
  for (let k = 0; k < 20; k++) {
    const a = (k / 20) * TAU;
    hemRing.push(socket(B.pelvis, Math.sin(a) * 0.19, Y.hip - Y.pelvis, -Math.cos(a) * 0.14));
  }
  /** The cloak's pin line on the current preset's grid (where it starts to hang), on the chest. */
  const cloakPins = [];
  const placeCloakPins = (cols, rows) => {
    for (const o of cloakPins) B.chest.remove(o);
    cloakPins.length = 0;
    const row = pinInfo(cols, rows)[rows - 1];
    for (const { rest } of row) cloakPins.push(socket(B.chest, rest.x, rest.y - Y.chest, rest.z));
  };
  placeCloakPins(budget.cloakCols, budget.pinRows ?? 1);
  const sockets = {
    pelvis: B.pelvis,
    chest: B.chest,
    head: B.head,
    handR: B.wristR,
    handL: B.wristL, // v2-callride: the left rein ends on this fist
    // The sash knot at the left hip; the tail hangs with its broad side along the body.
    hipKnot: (() => {
      const k = socket(B.pelvis, -0.158, 1.036 - Y.pelvis, -0.066);
      k.rotation.y = 2.33;
      return k;
    })(),
    /** Fixed ring of 20 sockets round the hips at hip height (as before). */
    hemRing,
    /** Pin line of the simulated cloak (one socket per cloak column; rebuilt with the preset). */
    cloakPins,
    /** The slung horn's mouthpiece, at the top of the right shoulder blade. */
    packTop: socket(B.chest, 0.13, 1.45 - Y.chest, 0.1),
    hoodTail: socket(B.head, 0, 1.62 - Y.head, 0.14),
  };

  // --- Own sun shadow, ground decal (contact occlusion and projected shadow) ---------------
  const selfShadow = createSelfShadow(ctx, mats.shared);
  const ground = createGroundShadow(mats.shared);
  ctx.scene?.add(ground.mesh);

  // --- Animation state ---------------------------------------------------------------------
  const target = new Float32Array(NCH);
  const layer = new Float32Array(NCH);
  const smoothPose = new Float32Array(NCH);
  let poseInit = false;
  let clock = 0;
  /** Gait phase in radians (Phi * 2 pi) for posture.js. */
  let phi = 0;
  let moveW = 0;
  let airW = 0;
  let rideW = 0;
  let mountW = 0;
  let slideW = 0;
  let hornW = 0;
  let hornHeld = false;
  let hornEvent = false;
  /** F raises the horn until the horn system answers that press with horn:sound. */
  let hornKeyLatch = false;
  let hornKeySpent = false;
  let gripW = 0;
  let cowlW = 0;
  let gogW = 0;
  const wear = { cowl: false, goggles: false };
  let idleTime = 0;
  let strapT = -1;
  let shiftSide = 1;
  let shiftT = 0;
  let shiftV = 0;
  const posture = createPosture();
  /** Landing compression and jump crouch: critical spring, its rate by the ground landed on. */
  const landSt = { x: 0, v: 0 };
  let landW = 16;
  /** Set by player.js while he crouches for a jump. */
  const jump = { dip: false };
  // Gait (docs/specs/v2-motion.md): feet, clock, measured inputs, lean spring, breathing.
  const gaitP = createParams();
  const terrainK = { kStep: 1, slopeLean: 0, base: 0, arms: 1, armsOut: 0 };
  const groundSpeed = createGroundSpeed();
  const feetM = createFeet();
  const feetIn = createFeetInput();
  const fpose = { f: 0, y: 0, x: 0, pitch: 0, planted: false, sp: 0, w: 0, heel: 0 };
  /** The shoulder blades' share of the arm swing, -1 (back) .. 1 (forward), by side. */
  const blade = { [-1]: 0, 1: 0 };
  const armO = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
  const leanSt = { x: 0, v: 0 };
  let feetReset = true;
  /** The player's target velocity (world, m/s), written by player.js each frame on foot. */
  const wish = { x: 0, z: 0, set: false, decel: BRAKE.decel };
  /** Walk-run latch, gait initiation, braking run, arm pendulums (fore-aft, turning), turn lead. */
  const latch = { on: false, w: 0 };
  const unevenWalk = createSandPattern(); // v3-gait: the uneven walk over open sand
  let initK = 0;
  let brakeW = 0;
  let stopW = 0;
  let stopNow = false;
  let stopV = 0;
  const armSwing = { x: 0, v: 0 };
  const armTurn = { x: 0, v: 0 };
  let elbowR = 0;
  let lastYawRate = 0;
  let aLat = 0;
  let lastVx = 0;
  let lastVz = 0;
  let leadHead = 0;
  let leadChest = 0;
  let vg = 0;
  let lastV = 0;
  let aLong = 0;
  let yawRate = 0;
  let lastYaw = NaN;
  let riseS = 0;
  let sideS = 0;
  let exertion = 0;
  let breathPh = 0;
  let previewPhi = 0;
  let lowestS = 0;
  /** Pelvis clamp drop, rate-limited (rig units). */
  let dropS = 0;
  let dropV = 0;
  const rollA = { x: 0, y: 0 };
  const rollB = { x: 0, y: 0 };
  let travelX = 0;
  let travelZ = -1;
  let lowQ = qName === 'low';
  let clampRun = 0;
  let clampLogged = false;
  /** Rig-space foot targets from the feet (filled in computePose, used in applyPose). */
  const footRig = {
    [-1]: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, n: new THREE.Vector3(0, 1, 0), planted: true, g: 0, swing: false, g1: 0, w: 0 },
    [1]: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, n: new THREE.Vector3(0, 1, 0), planted: true, g: 0, swing: false, g1: 0, w: 0 },
  };
  /** Overlay (v2-callride: stomp and other poses) and hand targets (rein grip), section 15. */
  let overlay = null;
  const overlayInfo = { freeFoot: 0, onFoot: true, speed: 0, phase: 0 };
  let freeFootSide = 0;
  const handT = { [-1]: new THREE.Vector3(), [1]: new THREE.Vector3() };
  const handOn = { [-1]: false, [1]: false };
  let handW = 0;
  let headYaw = 0;
  let headPitchLook = 0;
  let surge = 0;
  let surging = false;
  let lastHeading = 0;
  let turnRate = 0;
  let lastSaddleY = 0;
  let saddleVy = 0;
  let bounce = 0;
  let bounceV = 0;
  /** @type {null | { speed?: number, mode?: string, horn?: boolean, onGround?: boolean, idle?: number }} */
  let preview = null;
  /**
   * Foot plants for the footprint system: `count` increments per plant; the latest is also
   * in x, z, yaw, side, sprint; the last PLANT_LOG plants are in `log` (slot count % size).
   */
  const PLANT_LOG = 8;
  const plants = {
    count: 0,
    x: 0,
    z: 0,
    yaw: 0,
    side: 1,
    sprint: false,
    stomp: false,
    log: Array.from({ length: PLANT_LOG }, () => ({ x: 0, z: 0, yaw: 0, side: 1, sprint: false, stomp: false, weight: 1, drag: 0 })),
  };
  /** A reported strike from the feet: fill `plants` and its log. */
  const onStrike = (foot, rep) => {
    if (!rep) return;
    const L = feetM.last;
    plants.x = L.x;
    plants.z = L.z;
    plants.yaw = L.yaw;
    plants.side = L.side;
    plants.sprint = L.sprint;
    plants.stomp = L.stomp;
    const e = plants.log[(plants.count + 1) % PLANT_LOG];
    e.x = L.x;
    e.z = L.z;
    e.yaw = L.yaw;
    e.side = L.side;
    e.sprint = L.sprint;
    e.stomp = L.stomp;
    e.weight = L.weight;
    e.drag = L.drag;
    plants.count++;
  };

  // v2-play: the way down from the Waker (ride.js `ride.dismount`), and the two boot prints
  // where he lands.
  const dismountOf = (st) => (st.ride?.phase === 'dismounting' && st.mode === 'riding' ? st.ride.dismount ?? null : null);
  let landPrints = false;
  const printLanding = () => {
    landPrints = false;
    for (const side of SIDES) {
      const f = feetM.feet[side];
      const L = feetM.last;
      L.x = f.ax;
      L.z = f.az;
      L.yaw = f.yaw;
      L.side = side;
      L.sprint = true;
      L.stomp = false;
      onStrike(f, true);
    }
  };

  const offs = [
    ctx.events.on('horn:start', () => (hornEvent = true)),
    ctx.events.on('horn:cancel', () => {
      hornEvent = false;
      if (hornKeyLatch) hornKeySpent = true;
    }),
    ctx.events.on('horn:sound', () => {
      hornEvent = false;
      if (hornKeyLatch) hornKeySpent = true;
    }),
    ctx.events.on('player:land', (e) => {
      // Knees give 12 to 14 cm, deepest after 0.125 s on firm ground and 0.2 s on sand.
      const soft = ctx.state.player.surface === 'sand';
      landW = soft ? 5 : 8;
      landSt.v = -(soft ? 2.0 : 3.0) * clamp((e?.speed ?? 4) / 6, 0, 1);
    }),
    ctx.events.on('worm:surge:start', () => (surging = true)),
    ctx.events.on('worm:surge:end', () => (surging = false)),
    ctx.events.on('player:teleport', () => resetGait()),
    ctx.events.on('game:start', () => resetGait()),
  ];

  // Scratch objects (no allocation per frame).
  const rootQ = new THREE.Quaternion();
  const rigWorld = new THREE.Matrix4();
  const rigWorldInv = new THREE.Matrix4();
  const rigQWorld = new THREE.Quaternion();
  const rigQWorldInv = new THREE.Quaternion();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const camDir = new THREE.Vector3();
  const euler = new THREE.Euler();
  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();
  const thighQ = new THREE.Quaternion();
  const footQ = new THREE.Quaternion();
  const hipPos = new THREE.Vector3();
  const dvec = new THREE.Vector3();
  const pole = new THREE.Vector3();
  const tdir = new THREE.Vector3();
  const ax = new THREE.Vector3();
  const ay = new THREE.Vector3();
  const az = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const footTarget = new THREE.Vector3();
  const footT = { [-1]: new THREE.Vector3(), [1]: new THREE.Vector3() };
  const footPitch = { [-1]: 0, [1]: 0 };
  const footYaw = { [-1]: 0, [1]: 0 };
  const armQ = new THREE.Quaternion();
  // v3-rider: standing on the pad. `seatW` is how far the rig is on the pad's own frame (a
  // function of the ride's phase, so a load or a debug mount is seated at once), `holdW` how far
  // the boots are held to it.
  let seatW = 0;
  let holdW = 0;
  /** Getting off: the last leg pose of the way down, handed over to the feet on the sand. */
  let landB = 0;
  let landNew = false;
  const landT = { [-1]: new THREE.Vector3(), [1]: new THREE.Vector3() };
  const landP = { [-1]: 0, [1]: 0 };
  const seatP = new THREE.Vector3();
  const seatX = new THREE.Vector3();
  const seatY = new THREE.Vector3();
  const seatZ = new THREE.Vector3();
  const seatQ = new THREE.Quaternion();
  const bootT = new THREE.Vector3();
  const bootN = new THREE.Vector3();
  /** The live spine while the Caller is on the Waker or getting on or off, else null. */
  const rideSpine = (st) => (!preview && st.worm?.present && (st.mode === 'riding' || st.mode === 'mounting') ? ctx.systems?.worm?.spine ?? null : null);
  let poseInitLow = false;
  let lowestHold = 0;
  const footN = { [-1]: new THREE.Vector3(0, 1, 0), [1]: new THREE.Vector3(0, 1, 0) };
  const upLocal = new THREE.Vector3();
  const rigTargetQ = new THREE.Quaternion();
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const X_AXIS = new THREE.Vector3(1, 0, 0);
  const extra = { x: 0, y: 0, z: 0 };
  const IDENTITY = new THREE.Matrix4();
  const ik = { hip: 0, knee: 0, d: 0 };
  const info = { onFoot: true, speed: 0 };
  const hX = new THREE.Vector3();
  const hY = new THREE.Vector3();
  const hZ = new THREE.Vector3();
  const hornM = new THREE.Matrix4();
  const hornLocal = new THREE.Matrix4();

  /** Rig-space point to world. */
  const toWorld = (v, out) => out.copy(v).applyMatrix4(rigWorld);
  /** World point to rig space. */
  const toRig = (v, out) => out.copy(v).applyMatrix4(rigWorldInv);

  function setEuler(b, x, y, z, order) {
    euler.set(x, y, z, order);
    b.quaternion.setFromEuler(euler);
  }

  /**
   * Two-bone leg IK in rig space.
   * @param {number} side +1 right, -1 left
   * @param {THREE.Vector3} T ankle target (rig space)
   * @param {THREE.Quaternion} fq desired foot orientation (rig space)
   */
  function solveLeg(side, T, fq, out = 0.12) {
    const pel = B.pelvis;
    const hip = side > 0 ? B.hipR : B.hipL;
    const knee = side > 0 ? B.kneeR : B.kneeL;
    const ankle = side > 0 ? B.ankleR : B.ankleL;
    hipPos.copy(hip.position).applyQuaternion(pel.quaternion).add(pel.position);
    dvec.subVectors(T, hipPos);
    const D = dvec.length();
    const sol = twoBoneAngles(CONV.thigh, CONV.shin, D, ik);
    dvec.multiplyScalar(1 / Math.max(D, 1e-5));
    // Knees point forward and a little outward.
    pole.set(side * out, 0, -1).applyQuaternion(pel.quaternion);
    pole.addScaledVector(dvec, -pole.dot(dvec));
    if (pole.lengthSq() < 1e-6) pole.set(0, 0, -1);
    pole.normalize();
    tdir.copy(dvec).multiplyScalar(Math.cos(sol.hip)).addScaledVector(pole, Math.sin(sol.hip)).normalize();
    // Thigh frame: local -Y along the thigh, local -Z toward the pole.
    ay.copy(tdir).negate();
    az.copy(pole).addScaledVector(tdir, -pole.dot(tdir)).normalize().negate();
    ax.crossVectors(ay, az).normalize();
    basis.makeBasis(ax, ay, az);
    thighQ.setFromRotationMatrix(basis);
    qa.copy(pel.quaternion).invert();
    hip.quaternion.multiplyQuaternions(qa, thighQ);
    knee.quaternion.setFromAxisAngle(X_AXIS, -sol.knee);
    qb.multiplyQuaternions(thighQ, knee.quaternion).invert();
    ankle.quaternion.multiplyQuaternions(qb, fq);
  }

  /**
   * Foot orientation in rig space from a rig-space ground normal, the foot's yaw relative to
   * the rig (toe-out included; 0 points down -Z) and pitch.
   */
  function footOrientation(side, n, pitch, yawRel, out) {
    ay.copy(n);
    az.set(-Math.sin(yawRel), 0, -Math.cos(yawRel));
    az.addScaledVector(n, -az.dot(n)).normalize().negate();
    ax.crossVectors(ay, az).normalize();
    az.crossVectors(ax, ay).normalize();
    basis.makeBasis(ax, ay, az);
    out.setFromRotationMatrix(basis);
    qa.setFromAxisAngle(X_AXIS, pitch);
    out.multiply(qa);
    return out;
  }

  /**
   * Ground height (world) under a world xz on foot, without the sand sink (the feet sink
   * by their own rule): the heightfield, or rock pavement and talus when they stand more
   * than 0.05 above it (the player's own rule).
   */
  function groundY(x, z) {
    const h = ctx.world.heightAt(x, z);
    const top = ctx.systems?.scatter?.groundAt?.(x, z);
    return top !== undefined && top > h + 0.05 ? top : h;
  }

  /** Ground for the feet: a landing more than 0.45 from the root's ground is a ledge. */
  const feetGround = (x, z) =>
    footGroundClamp(groundY(x, z), root.position.y, Math.hypot(x - root.position.x, z - root.position.z));
  /** Ground normal for a foot (the root's on Low), tilted at most 0.5 from level. */
  const feetNormal = (foot, x, z) => {
    if (lowQ) v2.copy(nrm);
    else ctx.world.normalAt(x, z, v2);
    if (v2.y < 0.8776) {
      const h = Math.hypot(v2.x, v2.z) || 1;
      const k = 0.4794 / h;
      v2.set(v2.x * k, 0.8776, v2.z * k);
    }
    foot.nx = v2.x;
    foot.ny = v2.y;
    foot.nz = v2.z;
  };

  /**
   * Moving down a slope the hips travel along a line over the slope, low enough for the leg to
   * reach the ground ahead, instead of going down onto every foot that lands and up again as he
   * passes over it (13 cm a step at a run, and 10 cm in 6 frames as he set off). Returns what to
   * add to the height of a foot at x, z (world metres).
   */
  const DOWN = 0.6;
  function downLine(I, x, z) {
    const along = (x - I.x) * I.tx + (z - I.z) * I.tz;
    const k = smoothstep(0.05, 0.2, -I.rise) * smoothstep(-0.3, 1.1, I.v);
    return k * I.rise * (DOWN * gaitP.Lf * I.S - along);
  }

  /** Any foot in a gait swing (keeps the upper body moving until the last step lands). */
  function gaitSwinging() {
    return feetM.feet[-1].mode === SWING || feetM.feet[1].mode === SWING;
  }

  /** Drop the locks and the measured inputs (teleport, game start). */
  function resetGait() {
    feetReset = true;
    aLong = 0;
    yawRate = 0;
    lastYaw = NaN;
    leanSt.x = 0;
    leanSt.v = 0;
    latch.on = false;
    latch.w = 0;
    resetSandPattern(unevenWalk);
    initK = 0;
    brakeW = 0;
    stopW = 0;
    armSwing.x = 0;
    armSwing.v = 0;
    armTurn.x = 0;
    armTurn.v = 0;
    lastYawRate = 0;
    aLat = 0;
    leadHead = 0;
    leadChest = 0;
    groundSpeed.set = false;
    vg = 0;
    lastV = 0;
    for (const s of SIDES) {
      feetM.feet[s].px = NaN;
      feetM.feet[s].pz = NaN;
    }
  }

  /**
   * Run the foot state machine (live) or the closed form (preview) and fill `footRig` with
   * rig-space ankle targets, pitch, yaw, normal and the ground under each foot.
   */
  function runFeet(dt, st, v, onFoot, onGround, sand, m, gk) {
    const S = rig.scale.x;
    if (preview) {
      for (const side of SIDES) {
        const fr = footRig[side];
        const pf = posture.feet[side];
        footPose(previewPhi + (side > 0 ? 0.5 : 0), gaitP, side, fpose);
        const ix = side * (0.105 + pf.wx);
        const iz = pf.wz;
        fr.x = lerp(ix, fpose.x, m);
        fr.z = lerp(iz, target[CH.pelZ] - fpose.f, m);
        toWorld(v1.set(fr.x, 0, fr.z), v1);
        toRig(v2.set(v1.x, groundY(v1.x, v1.z), v1.z), v2);
        fr.g = v2.y;
        fr.y = v2.y + lerp(CONV.ankleH, fpose.y, m);
        fr.pitch = fpose.pitch * m;
        fr.yaw = -side * lerp(0.12, 0.07, gaitP.r);
        fr.planted = fpose.planted || m < 0.5;
        fr.swing = !fr.planted;
        ctx.world.normalAt(v1.x, v1.z, fr.n);
        fr.n.applyQuaternion(rigQWorldInv).normalize();
      }
      return;
    }
    if (!onFoot) return;
    const I = feetIn;
    I.dt = dt;
    I.x = root.position.x;
    I.y = root.position.y;
    I.z = root.position.z;
    I.yaw = root.rotation.y;
    I.tx = travelX;
    I.tz = travelZ;
    I.ds = groundSpeed.ds;
    I.v = v;
    I.vg = vg;
    I.aLong = aLong;
    I.yawRate = yawRate;
    I.onGround = onGround;
    I.sand = sand;
    I.rise = riseS;
    I.S = S;
    I.pelFwd = -target[CH.pelZ];
    // The pelvis stands on the lowest planted foot (sunk in sand): the reach is measured there.
    I.pelY = target[CH.pelY] + lowestS;
    // The hip joints as this frame will draw them (applyPose smooths the pelvis channels): a
    // run's leg is a centimetre from straight at the push-off, ten degrees of knee.
    {
      const k = poseInit ? damp(CONV.smooth + 31 * moveW, dt) : 1;
      const ch = (i) => (poseInit ? smoothPose[i] + (target[i] - smoothPose[i]) * k : target[i]);
      euler.set(ch(CH.pelPitch), ch(CH.pelYaw), ch(CH.pelRoll), 'YXZ');
      qa.setFromEuler(euler);
      for (const side of SIDES) {
        v1.copy((side > 0 ? B.hipR : B.hipL).position).applyQuaternion(qa);
        v1.x += ch(CH.pelX);
        v1.y += CONV.pelvisY + ch(CH.pelY) + lowestS - dropS;
        v1.z += ch(CH.pelZ);
        v1.multiplyScalar(S).applyQuaternion(root.quaternion);
        const h = I.hip[side];
        h.x = v1.x;
        h.y = v1.y;
        h.z = v1.z;
      }
      I.hipOn = poseInitLow && !feetReset;
      I.hipK = k;
    }
    // Stopping (section 9.2): the wish along the travel is nothing, or reversed.
    I.stop = onGround && stopNow;
    I.vStop = stopV;
    I.decel = wish.decel;
    I.go = wish.set && Math.hypot(wish.x, wish.z) > 0.3;
    I.loadSide = posture.state.w > 0.3 ? 1 : posture.state.w < -0.3 ? -1 : 0;
    I.kStep = terrainK.kStep;
    I.m = lodFar ? 0 : m;
    I.ground = feetGround;
    I.normal = feetNormal;
    I.predict = !lowQ;
    I.slip = !lowQ;
    for (const side of SIDES) {
      const pf = posture.feet[side];
      const id = I.idle[side];
      id.x = side * (0.105 + pf.wx + 0.06 * hornW * (1 - m));
      id.f = -pf.wz;
    }
    if (slideW > 0.3) {
      // Slope slide: feet braced under the slide pose, carried with the body.
      I.idle[-1].x = -0.16;
      I.idle[-1].f = 0.22;
      I.idle[1].x = 0.16;
      I.idle[1].f = -0.2;
      feetReset = true;
    }
    I.idleStep = posture.feet[1].t >= 0 ? 1 : posture.feet[-1].t >= 0 ? -1 : 0;
    const fr0 = I.free;
    fr0.side = freeFootSide;
    if (freeFootSide) {
      const R = freeFootSide > 0;
      fr0.x = target[R ? CH.fRx : CH.fLx];
      fr0.f = -target[R ? CH.fRz : CH.fLz];
      fr0.y = target[R ? CH.fRy : CH.fLy] + CONV.ankleH;
      fr0.pitch = target[R ? CH.toeR : CH.toeL];
      target[R ? CH.fRx : CH.fLx] = 0;
      target[R ? CH.fRy : CH.fLy] = 0;
      target[R ? CH.fRz : CH.fLz] = 0;
      target[R ? CH.toeR : CH.toeL] = 0;
    }
    if (feetReset) {
      resetFeet(feetM, I);
      feetReset = false;
      if (landPrints && onFoot) printLanding(); // v2-play: down from the Waker, both boots
    }
    updateFeet(feetM, I, gaitP, onStrike);
    for (const side of SIDES) {
      const f = feetM.feet[side];
      const fr = footRig[side];
      toRig(v1.set(f.ax, f.ay, f.az), v1);
      fr.x = v1.x;
      fr.y = v1.y;
      fr.z = v1.z;
      fr.pitch = f.pitch;
      fr.yaw = Math.atan2(Math.sin(f.fyaw - I.yaw), Math.cos(f.fyaw - I.yaw));
      fr.planted = f.mode === STANCE;
      fr.swing = f.mode === SWING;
      if (fr.planted) {
        fr.n.set(f.nx, f.ny, f.nz).applyQuaternion(rigQWorldInv).normalize();
        const sink = sand ? sandSink(f.sp, m > 0.5) : 0;
        let gy = f.ly - sink;
        if (I.rise > 0.05) {
          // Climbing, a foot behind the hip stands lower by the slope: measured from the slope,
          // so the pelvis does not sink onto it at every step (14 cm a step up a 0.53 grade).
          const along = (f.lx - I.x) * I.tx + (f.lz - I.z) * I.tz;
          if (along < 0) gy -= I.rise * along * smoothstep(0.05, 0.2, I.rise);
        } else if (I.rise < -0.05) gy += downLine(I, f.lx, f.lz);
        fr.g = (gy - I.y) / S;
      } else {
        // A swing foot turns from the take-off ground's tilt to the landing's (gait.js).
        if (fr.swing) fr.n.set(f.nx, f.ny, f.nz).applyQuaternion(rigQWorldInv).normalize();
        else fr.n.lerp(Y_AXIS, damp(6, dt)).normalize();
        fr.g = f.mode === SWING ? (f.gy0 + (f.gy1 - f.gy0) * f.w - I.y) / S : 0;
        fr.g1 = f.mode === SWING ? (f.gy1 + (I.rise < -0.05 ? downLine(I, f.gx1, f.gz1) : 0) - I.y) / S : 0;
        fr.w = f.mode === SWING && !f.timed ? f.w : 0;
      }
    }
  }

  // ---------------------------------------------------------------------------------------
  /** Compute the target pose for this frame into `target`. */  // ---------------------------------------------------------------------------------------
  /** Compute the target pose for this frame into `target`. */
  function computePose(dt, st) {
    const p = st.player;
    const mode = preview?.mode ?? st.mode;
    const riding = mode === 'riding' || mode === 'ride';
    const mounting = mode === 'mounting' || mode === 'mount';
    const onFoot = !riding && !mounting;
    const speed = preview ? (preview.speed ?? 0) : Math.hypot(p.velocity.x, p.velocity.z);
    const onGround = preview ? (preview.onGround ?? true) : p.onGround;

    // ---- Gait inputs (v2-motion section 5): measured ground travel, not the velocity -------
    const yaw = root.rotation.y;
    updateGroundSpeed(groundSpeed, root.position.x, root.position.z, yaw, onFoot && !preview ? dt : 0);
    if (groundSpeed.teleported || !onFoot) feetReset = true;
    const v = preview ? Math.max(0, preview.speed ?? 0) : onFoot ? groundSpeed.speed : 0;
    vg += (v - vg) * damp(6, dt);
    if (dt > 1e-5) {
      // From the body's own velocity: the measured speed lags, and the trunk was still leaning
      // back a quarter of a second after he had stopped.
      aLong += (clamp((speed - lastV) / dt, -16, 12) - aLong) * damp(10, dt);
      if (Number.isFinite(lastYaw)) {
        const dy = Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw));
        yawRate += (clamp(dy / dt, -10, 10) - yawRate) * damp(8, dt);
      }
    }
    // Sideways acceleration of the path itself (the velocity turning), for the bank: turning on
    // the spot or right round is no bend and gets no lean.
    {
      const pvx = p.velocity.x;
      const pvz = p.velocity.z;
      let aSide = 0;
      if (speed > 0.8 && lastV > 0.8 && dt > 1e-5) {
        const cr = pvx * lastVz - pvz * lastVx;
        const dt2 = pvx * lastVx + pvz * lastVz;
        if (dt2 > 0) aSide = clamp((speed * Math.atan2(cr, dt2)) / dt, -16, 16);
      }
      aLat += (aSide - aLat) * damp(8, dt);
      lastVx = pvx;
      lastVz = pvz;
    }
    lastV = speed;
    lastYaw = yaw;
    if (preview) {
      aLong = 0;
      yawRate = 0;
      aLat = 0;
    }
    gaitParams(vg, gaitP, preview ? undefined : stepLatch(latch, Math.min(speed, v + 1.2), dt));
    const g = smoothstep(1.8, 8.5, vg);

    moveW += ((onFoot && (v > 0.25 || gaitSwinging()) ? 1 : 0) - moveW) * damp(CONV.blend, dt);
    airW += ((onFoot && !onGround ? 1 : 0) - airW) * damp(onGround ? 10 : 6, dt);
    rideW += ((riding ? 1 : 0) - rideW) * damp(CONV.blend * 0.7, dt);
    mountW += ((mounting ? 1 : 0) - mountW) * damp(CONV.blend, dt);
    gripW = rideW;
    wearState(mode, ctx.world.storm ?? 0, preview, wear);
    cowlW += ((wear.cowl ? 1 : 0) - cowlW) * damp(preview ? 50 : 3, dt);
    gogW += ((wear.goggles ? 1 : 0) - gogW) * damp(preview ? 50 : 3, dt);
    ctx.world.normalAt(p.position.x, p.position.z, nrm);
    const sliding = onFoot && onGround && !preview && nrm.y < Math.cos((38 * Math.PI) / 180);
    slideW += ((sliding ? 1 : 0) - slideW) * damp(5, dt);
    // Travel direction: the measured travel while moving, the facing when slow.
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const tw = preview ? 0 : smoothstep(0.2, 0.6, v);
    let tdx = lerp(fwdX, groundSpeed.dirX, tw);
    let tdz = lerp(fwdZ, groundSpeed.dirZ, tw);
    const tl = Math.hypot(tdx, tdz);
    if (tl < 0.2) {
      tdx = fwdX;
      tdz = fwdZ;
    } else {
      tdx /= tl;
      tdz /= tl;
    }
    travelX = tdx;
    travelZ = tdz;
    const ny = Math.max(nrm.y, 0.2);
    const riseT = preview || !onFoot ? 0 : clamp(-(nrm.x * tdx + nrm.z * tdz) / ny, -0.8, 0.8);
    const sideT = preview || !onFoot ? 0 : clamp(-(nrm.x * -tdz + nrm.z * tdx) / ny, -0.8, 0.8);
    riseS += (riseT - riseS) * damp(6, dt);
    sideS += (sideT - sideS) * damp(6, dt);
    const surface = p.surface;
    const sand = !preview && surface === 'sand';
    terrainParams(gaitP, riseS, sand, !preview && surface === 'water', terrainK);
    // Stopping (section 9.2): the wish along the travel is nothing, or reversed. Still fast, he
    // runs it down with shorter strides that strike further ahead; slower, timed steps (gait.js).
    stopV = Math.hypot(p.velocity.x, p.velocity.z);
    const wishL = wish.set ? Math.hypot(wish.x, wish.z) : stopV;
    const wishA = wish.set ? wish.x * tdx + wish.z * tdz : stopV;
    stopNow = !preview && onFoot && stopV > 0.05 && wishA < 0.3 && (wishL < 0.3 || wishA < -0.85 * wishL);
    brakeW += ((stopNow && stopV > BRAKE.step ? 1 : 0) - brakeW) * damp(12, dt);
    if (brakeW > 0.01) brakeParams(gaitP, brakeW);
    // v3-gait: walking steadily over open sand his steps are uneven. Ordinary steps for a start,
    // a stop, a sharp turn, a steep face or a storm, at once.
    if (!preview) {
      const straight = wish.set ? wishA > 0.82 * wishL : true;
      const open = sand && onFoot && onGround && !stopNow && straight && wishL > 0.9 && vg > 0.9 && moveW > 0.8 && slideW < 0.1;
      fadeSandPattern(unevenWalk, open ? (1 - smoothstep(0.16, 0.32, Math.abs(riseS))) * (1 - posture.state.brace) : 0, dt);
      applySandPattern(unevenWalk, gaitP, feetM.Phi);
    }
    stopW += ((stopNow && stopV > 0.4 ? 1 : 0) - stopW) * damp(10, dt);
    terrainK.base -= BRAKE.sink * stopW * clamp(vg / 2.5, 0, 1);

    // Horn: the horn:* events; F held on foot raises it too, until the horn system answers
    // that press (horn:sound or horn:cancel), so a refused call does not leave it at the lips.
    const keyDown = !!ctx.input?.down?.('KeyF');
    if (!keyDown) {
      hornKeyLatch = false;
      hornKeySpent = false;
    } else if (!hornKeyLatch) hornKeyLatch = true;
    hornHeld = onFoot && !!preview?.horn; // v2-callride: the call is a stomp now; the horn stays slung (old views raise it via preview)
    hornW = clamp(hornW + (hornHeld ? dt / 0.35 : -dt / 0.5), 0, 1);

    // Idle bookkeeping: weight shift every 7 s, one strap gesture after 9 s.
    const idle = onFoot && speed < 0.3 && onGround && !hornHeld;
    idleTime = idle ? idleTime + dt : 0;
    if (preview?.idle !== undefined) idleTime = preview.idle;
    shiftT += dt;
    if (shiftT > 7) {
      shiftT = 0;
      shiftSide = -shiftSide;
    }
    shiftV += (shiftSide - shiftV) * damp(2.5, dt);
    shiftV = posture.weight(dt, idle && moveW < 0.5);
    if (idle && idleTime > 9 && strapT < 0) strapT = 0;
    if (!idle) strapT = -1;
    let strapE = 0;
    if (strapT >= 0) {
      strapT += dt;
      if (strapT < 2.2) strapE = Math.sin((Math.PI * strapT) / 2.2) ** 2;
      if (strapT > 2.2 && idleTime < 9.5) strapT = -1;
    }

    // Landing compression and the crouch before a jump: critically damped, back to 0.
    if (jump.dip) landW = 16;
    const landY = clamp(stepCritical(landSt, jump.dip ? -0.08 : 0, dt, jump.dip ? 25 : landW), -0.18, 0.03);

    // Riding dynamics.
    const w = st.worm;
    if (w && w.present) {
      let dh = (w.heading ?? 0) - lastHeading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      lastHeading = w.heading ?? 0;
      turnRate += (dh / Math.max(dt, 1e-4) - turnRate) * damp(4, dt);
      const vy = (w.saddle.y - lastSaddleY) / Math.max(dt, 1e-4);
      const ay2 = (vy - saddleVy) / Math.max(dt, 1e-4);
      saddleVy = vy;
      lastSaddleY = w.saddle.y;
      if (riding) {
        bounceV += (-40 * bounce - 9 * bounceV - clamp(ay2, -60, 60) * 0.02) * dt;
        bounce = clamp(bounce + bounceV * dt, -0.08, 0.08);
      }
    }
    surge += ((surging ? 1 : 0) - surge) * damp(3, dt);
    const breach = w?.phase === 'breach' ? 1 : 0;

    // Head looks where the camera looks (clamped), only on foot.
    ctx.camera.getWorldDirection(camDir);
    const camYaw = Math.atan2(-camDir.x, -camDir.z);
    let rel = camYaw - root.rotation.y;
    rel = Math.atan2(Math.sin(rel), Math.cos(rel));
    const lookYaw = Math.abs(rel) > 2.0 || preview ? 0 : clamp(rel, -0.6, 0.6);
    headYaw += (lookYaw - headYaw) * damp(4, dt);
    const lookPitch = preview ? 0 : clamp(Math.asin(clamp(camDir.y, -1, 1)) * 0.5, -0.3, 0.3);
    headPitchLook += (lookPitch - headPitchLook) * damp(4, dt);

    target.fill(0);

    // ---- Ground layer: idle blended into gait (v2-motion sections 7, 8, 12) ---------------
    layer.fill(0);
    const m = moveW;
    const idleK = 1 - m;
    // Clock: the live feet own it; a preview advances it with its speed (or sets it).
    if (preview) {
      previewPhi += (v * dt) / (2 * gaitP.step * rig.scale.x);
      if (preview.phase !== undefined) previewPhi = preview.phase;
      previewPhi -= Math.floor(previewPhi);
    }
    const Phi = preview ? previewPhi : feetM.Phi - Math.floor(feetM.Phi);
    phi = Phi * TAU;
    const beta = gaitP.beta;
    const r = gaitP.r;
    // Exertion and breathing (section 12).
    if (vg > 6.5) exertion = Math.min(1, exertion + 0.25 * dt);
    else if (vg > 2.6) exertion = Math.min(1, exertion + 0.06 * dt);
    else exertion = Math.max(0, exertion - 0.08 * dt);
    breathPh += dt * (0.22 + 0.35 * exertion);
    if (breathPh > 1000) breathPh -= 1000;
    const breath = Math.sin(breathPh * TAU);
    const E = exertion;

    // Pelvis height: vault at a walk, bounce with a flight arc at a run (clamped in applyPose).
    // Standing knees soft but not crouched (about 22 degrees; -0.02 read as a squat).
    layer[CH.pelY] = (pelvisCurve(Phi, gaitP, terrainK.base) - gaitP.drop) * m - 0.008 * idleK + landY;
    // Initiation (v2-play 3.4): the weight goes over the foot that stays and a little ahead.
    const starting = !preview && wish.set && wishL > 0.3 && feetM.tGo < INITIATE.lean;
    initK += ((starting ? 1 : 0) - initK) * damp(starting ? 16 : 7, dt);
    // Hips: the swing leg's hip travels forward with it; the swing-side hip drops; the
    // pelvis rides over the stance foot. One sine a stride each, so left and right are alike
    // and nothing steps at a strike.
    const TA = armShift(r, beta);
    const yawA = pelYawAmp(vg, r) * m;
    const pelYaw = yawA * -Math.cos(TAU * (Phi - 0.02 + TA));
    const pelRoll = lerp(0.075, 0.03, r) * listCurve(Phi) * m;
    const hush = gaitP.hush * m; // v3-gait: a careful step, the weight well over the leg he stands on
    const swayA = lerp(lerp(0.035, 0.0195, clamp((vg - 0.7) / 0.9, 0, 1)), 0.012, r) + 0.009 * hush;
    layer[CH.pelYaw] = pelYaw;
    layer[CH.pelRoll] = pelRoll + 0.05 * shiftV * idleK;
    layer[CH.pelX] = swayA * swayCurve(Phi, beta) * m + (0.034 * shiftV + 0.004 * Math.sin(clock * TAU * 0.3)) * idleK + 0.02 * clamp(sideS * 2, -1, 1) * m + 0.03 * feetM.standSide * initK;
    // Lean (section 8): speed, acceleration (the line from the feet to the body's weight
    // tilts by atan(a / g); the trunk shows 0.4 of it) and slope, through a spring.
    // (Braking, the lean back is given up as he comes to the stand, or he rocks back after it.)
    const accel = aLong < 0 ? aLong * clamp(speed / 1.6, 0, 1) : aLong;
    const leanT = clamp((gaitP.lean + 0.4 * Math.atan(accel / 9.81) + terrainK.slopeLean) * (onFoot ? 1 : 0), -0.22, 0.42);
    const lean = stepLean(leanSt, preview ? gaitP.lean : leanT, dt);
    // Landing and crouching fold the trunk over the bent knees, the seat a little back.
    const fold = -landY;
    layer[CH.pelPitch] = -0.4 * lean - 0.02 * initK - 0.9 * fold;
    layer[CH.pelZ] = -0.3 * Math.sin(lean) - 0.02 * initK + 0.35 * fold + 0.003 * Math.sin(clock * TAU * 0.19) * idleK + gaitP.lag * m;
    // Neutral stance: ears over shoulders over hips over ankles (section 12).
    const nod = 0.015 * r * Math.cos(4 * Math.PI * (Phi - 0.05)) * m;
    layer[CH.spPitch] = -0.33 * lean - 0.03 * initK - 0.035 * hush - 0.9 * fold - 0.03 * idleK + (-0.5 * (0.012 + 0.02 * E) * breath) * idleK;
    layer[CH.chPitch] = -0.27 * lean - 0.02 * idleK + (0.012 + 0.02 * E) * breath * idleK - nod;
    // Shoulders against the hips: they lag by chestLag, a third of a cycle at a walk and half
    // at a run (with the arms). The spine bone undoes half of the pelvis's yaw (applyPose).
    const thorax = lerp(0.85, 1.25, r) * yawA * -Math.cos(TAU * (Phi - 0.02 + TA - chestLag(vg, r)));
    const spYaw = -0.3 * r * pelYaw;
    // Turning (section 9.3, v2-play 3.8): the eyes go first, the shoulders follow, the hips
    // are the body's own turn.
    let wishErr = 0;
    if (!preview && wish.set && wishL > 0.3 && onFoot) {
      wishErr = Math.atan2(-wish.x, -wish.z) - yaw;
      wishErr = Math.atan2(Math.sin(wishErr), Math.cos(wishErr));
    }
    leadHead += (clamp(0.5 * wishErr, -0.44, 0.44) - leadHead) * damp(6.93, dt);
    leadChest += (clamp(0.25 * wishErr, -0.3, 0.3) - leadChest) * damp(4.95, dt);
    layer[CH.chYaw] = thorax - 0.5 * pelYaw - spYaw + leadChest;
    layer[CH.spYaw] = spYaw;
    const spRoll = -0.5 * pelRoll;
    const chRoll = -0.3 * pelRoll;
    // Across a slope the trunk stays plumb.
    const plumb = clamp(0.25 * Math.atan(sideS), -0.12, 0.12) * m;
    layer[CH.spRoll] = spRoll - 0.03 * shiftV * idleK + plumb;
    layer[CH.chRoll] = chRoll - 0.025 * shiftV * idleK + plumb;
    layer[CH.breath] = breath * idleK;
    // Head: the eyes stay on the horizon and on a point ahead (a small nod against the bob);
    // facing and tilt steady through the cycle. Moving, he looks where he goes.
    const chainRoll = pelRoll + spRoll + chRoll;
    const bob = pelvisCurve(Phi, gaitP) - pelvisBase(gaitP);
    layer[CH.hdPitch] = 0.85 * lean + 0.02 * hush + 1.2 * fold + nod - Math.atan(bob / 1.5) * m + 0.03 * idleK + headPitchLook + 0.04 * Math.sin(clock * 0.63) * idleK;
    layer[CH.hdYaw] =
      clamp(headYaw * lerp(1, 0.35, m) + leadHead, -0.9, 0.9) - 0.9 * thorax + 0.22 * Math.sin(clock * TAU * 0.1 + 1.3) * Math.sin(clock * 0.37) * idleK;
    layer[CH.hdRoll] = -0.8 * chainRoll;
    // Bank into the turn: the hips move in over the feet, the trunk shows part of the lean,
    // the head stays nearly level.
    const bankMax = lerp(0.26, 0.45, r);
    const bank = clamp(0.6 * Math.atan(aLat / 9.81), -bankMax, bankMax) * m;
    layer[CH.pelRoll] += 0.25 * bank;
    layer[CH.spRoll] += 0.15 * bank;
    layer[CH.chRoll] += 0.1 * bank;
    layer[CH.hdRoll] -= 0.35 * bank;
    layer[CH.pelX] -= clamp(0.9 * Math.sin(0.5 * bank), -0.12, 0.12);
    // Arms, opposite the legs (section 8); at rest they hang beside the thigh seam. They hang
    // from the shoulders: a start leaves them behind, a stop swings them on, a turn drags the
    // outer arm (two pendulums at about 1 Hz over the gait's own swing).
    stepSpring(armSwing, preview ? 0 : -0.25 * Math.atan(accel / 9.81), dt, 6.5, 0.4);
    armTurn.v -= 0.3 * (yawRate - lastYawRate);
    lastYawRate = yawRate;
    stepSpring(armTurn, 0, dt, 6.5, 0.4);
    // Slowing from a run the swing dies first and the elbows open after it: with both together
    // the front arm reached out straight while he stopped.
    elbowR += (r - elbowR) * damp(r > elbowR ? 14 : 7, dt);
    // Bent arms are short pendulums held at the ribs: a stop hardly carries them forward.
    const carry = armSwing.x > 0 ? armSwing.x * (1 - 0.9 * elbowR) : armSwing.x;
    const loose = 1 - 0.7 * posture.state.brace;
    const hang = (onFoot ? 1 : 0) * loose;
    for (const side of SIDES) {
      const R = side > 0;
      // Arms read the gait speed, but never more than the body is doing: they settle as he stops.
      armPose(Phi, Math.min(vg, v + 0.4), side, r, armO, beta, elbowR);
      const k = terrainK.arms * m * loose * (1 - 0.65 * stopW) * (1 - 0.35 * hush);
      const extraSw = clamp(carry + side * armTurn.x, -0.4, 0.4) * hang;
      layer[R ? CH.shRp : CH.shLp] = armO.sh * k + extraSw - 0.32 * stopW * elbowR + 1.2 * fold + (R ? 0.0 : 0.03) * idleK;
      layer[R ? CH.elR : CH.elL] = armO.el * m + 0.5 * Math.max(-0.2, extraSw) + 1.5 * fold + (R ? 0.2 : 0.26) * idleK;
      layer[R ? CH.shRr : CH.shLr] = (armO.out + terrainK.armsOut) * m + 0.8 * fold + 0.07 * idleK;
      layer[R ? CH.shRy : CH.shLy] = armO.twist * m;
      layer[R ? CH.wrRp : CH.wrLp] = armO.wr * m + 0.1 * idleK;
      blade[side] = armO.q * k;
    }
    // Strap-adjust gesture (right hand to the left strap).
    if (strapE > 0) {
      layer[CH.shRp] += 0.95 * strapE;
      layer[CH.shRr] += -0.3 * strapE;
      layer[CH.shRy] += 1.0 * strapE;
      layer[CH.elR] += 1.85 * strapE;
      layer[CH.hdPitch] += -0.18 * strapE;
      layer[CH.hdYaw] += -0.2 * strapE;
    }
    // Horn raise: right arm brings the horn to the mouth, left hand to the hip, head back.
    if (hornW > 0) {
      const hw = hornW * hornW * (3 - 2 * hornW);
      const mix = (k, v) => (layer[k] += (v - layer[k]) * hw);
      mix(CH.shRp, 1.95);
      mix(CH.shRr, -0.05);
      mix(CH.shRy, -0.6);
      mix(CH.elR, 2.0);
      mix(CH.wrRp, -0.2);
      mix(CH.shLp, -0.25);
      mix(CH.shLr, 0.45);
      mix(CH.shLy, 0.7);
      mix(CH.elL, 1.35);
      mix(CH.hdPitch, 0.2);
      mix(CH.chPitch, 0.07);
      mix(CH.spPitch, 0.03);
    }
    // Slope slide: crouched, arms out for balance.
    if (slideW > 0.001) {
      const k = slideW;
      layer[CH.spPitch] += (-0.3 - layer[CH.spPitch]) * k;
      layer[CH.pelY] += (-0.2 - layer[CH.pelY]) * k;
      layer[CH.shLr] += (0.9 - layer[CH.shLr]) * k;
      layer[CH.shRr] += (0.9 - layer[CH.shRr]) * k;
      layer[CH.fLz] += (-0.22 - layer[CH.fLz]) * k;
      layer[CH.fRz] += (0.2 - layer[CH.fRz]) * k;
      layer[CH.fLx] += (-0.16 - layer[CH.fLx]) * k;
      layer[CH.fRx] += (0.16 - layer[CH.fRx]) * k;
    }
    const groundK = Math.max(0, 1 - airW - rideW - mountW);
    posture.apply(layer, CH, dt, phi, v, m, g, hornW, yaw, ctx.world, clothRig.localWind, !!preview);
    // The feet are not channels on the ground layer: they come from the foot state machine.
    for (let i = CH.fLx; i <= CH.toeR; i++) layer[i] = 0;
    addPose(target, layer, groundK);

    // ---- Air layer ----------------------------------------------------------------------
    if (airW > 0.001) {
      layer.fill(0);
      layer[CH.fLx] = -0.12;
      layer[CH.fLy] = 0.2;
      layer[CH.fLz] = -0.12;
      layer[CH.fRx] = 0.12;
      layer[CH.fRy] = 0.14;
      layer[CH.fRz] = 0.16;
      layer[CH.toeL] = -0.3;
      layer[CH.toeR] = -0.45;
      layer[CH.pelY] = -0.02;
      layer[CH.spPitch] = -0.12;
      layer[CH.shLr] = 0.55;
      layer[CH.shRr] = 0.55;
      layer[CH.shLp] = 0.3;
      layer[CH.shRp] = 0.1;
      layer[CH.elL] = 0.55;
      layer[CH.elR] = 0.45;
      layer[CH.hdPitch] = 0.06;
      addPose(target, layer, Math.min(airW, 1 - rideW - mountW));
    }
    // ---- Ride layer: braced kneel on the saddle -------------------------------------------
    // Knees and shins on the saddle plane (knee y about 0.05, insteps flat behind), hips
    // over the knees, chest forward over the hands, which hold the handhold rope.
    if (rideW > 0.001) {
      layer.fill(0);
      const lean2 = 0.3 + 0.25 * surge - 0.45 * breach;
      layer[CH.pelY] = 0.475 - CONV.pelvisY + bounce;
      layer[CH.pelZ] = 0.02;
      layer[CH.pelPitch] = -0.32;
      layer[CH.pelRoll] = clamp(-turnRate * 0.9, -0.35, 0.35);
      layer[CH.spPitch] = -lean2 * 0.6;
      layer[CH.chPitch] = -lean2 * 0.4;
      layer[CH.hdPitch] = 0.5 + lean2 * 0.45;
      layer[CH.hdYaw] = headYaw * 0.5;
      for (const side of SIDES) {
        const R = side > 0;
        layer[R ? CH.fRx : CH.fLx] = side * 0.15;
        layer[R ? CH.fRy : CH.fLy] = -0.05;
        layer[R ? CH.fRz : CH.fLz] = 0.27;
        layer[R ? CH.toeR : CH.toeL] = -2.85;
      }
      layer[CH.shLp] = 1.05;
      layer[CH.shRp] = 1.05;
      layer[CH.shLr] = 0.05;
      layer[CH.shRr] = 0.05;
      layer[CH.shLy] = -0.35;
      layer[CH.shRy] = -0.35;
      layer[CH.elL] = 0.95;
      layer[CH.elR] = 0.95;
      layer[CH.wrLp] = 0.35;
      layer[CH.wrRp] = 0.35;
      // v2-callride: the standing stance with a rein in each fist replaces the kneel.
      ctx.systems.rideRig?.pose?.(layer, CH, bounce, dt);
      const off = dismountOf(st); // v2-play: getting off, to either side
      if (off) {
        dismountPose(layer, CH, off.k, off.side);
        gripW = rideW * (1 - dismountWeight(off.k));
        landPrints = true;
      }
      addPose(target, layer, rideW);
    }
    // ---- Mount layer: pulled along the tether ------------------------------------------
    if (mountW > 0.001) {
      layer.fill(0);
      layer[CH.pelY] = -0.1;
      layer[CH.pelPitch] = -0.5;
      layer[CH.spPitch] = -0.35;
      layer[CH.chPitch] = -0.15;
      layer[CH.hdPitch] = 0.6;
      layer[CH.shLp] = 2.4;
      layer[CH.shRp] = 2.3;
      layer[CH.shLr] = -0.05;
      layer[CH.shRr] = -0.05;
      layer[CH.elL] = 0.25;
      layer[CH.elR] = 0.3;
      layer[CH.fLx] = -0.12;
      layer[CH.fLy] = 0.4;
      layer[CH.fLz] = 0.5;
      layer[CH.fRx] = 0.12;
      layer[CH.fRy] = 0.3;
      layer[CH.fRz] = 0.42;
      layer[CH.toeL] = -0.7;
      layer[CH.toeR] = -0.6;
      addPose(target, layer, mountW);
    }
    // Overlay (another track's poses: stomp, gestures) over everything above.
    freeFootSide = 0;
    if (overlay) {
      overlayInfo.freeFoot = 0;
      overlayInfo.onFoot = onFoot;
      overlayInfo.speed = v;
      overlayInfo.phase = Phi;
      overlay(target, CH, dt, overlayInfo);
      const ff = overlayInfo.freeFoot;
      if (onFoot && (ff === 1 || ff === -1)) freeFootSide = ff;
    }
    // v2-join: the stomping call (src/call/callSystem.js) poses the body and frees the right
    // foot, blended from where that foot is now so the fade does not pull it to the centre.
    const callSys = onFoot && !preview ? ctx.systems.call : null;
    if (callSys && callSys.weight > 0.0005) {
      const fr = footRig[1];
      target[CH.fRx] = fr.x;
      target[CH.fRy] = fr.y - CONV.ankleH;
      target[CH.fRz] = fr.z;
      target[CH.toeR] = fr.pitch;
      callSys.pose(target, CH);
      freeFootSide = 1;
    }
    // Feet that are on the ground layer come from the feet, only on foot.
    const gk = onFoot ? groundK : 0;
    target[CH.gndL] = gk;
    target[CH.gndR] = gk;
    runFeet(dt, st, v, onFoot, onGround, sand, m, gk);
    // The pelvis curve was read on the clock before the feet advanced it this frame.
    if (onFoot && !preview) target[CH.pelY] += feetM.pelD * gk;
    info.onFoot = onFoot;
    info.speed = speed;
    return info;
  }

  function surfaceSand(st) {
    return st.player.surface === 'sand';
  }

  // ---------------------------------------------------------------------------------------
  /** Move a rig-space point out of the drawn hide until it stands `clear` metres off it. */
  function clearHide(spine, p, clear) {
    bootT.copy(p).applyMatrix4(rigWorld);
    const gap = hideGap(spine, bootT, bootN);
    if (gap < clear) p.copy(bootT.addScaledVector(bootN, clear - gap).applyMatrix4(rigWorldInv));
  }

  /**
   * On the way down no boot goes into the hide; on the sand the feet take over from the last pose
   * of the way down in 0.2 s (at once, the knee turned 39 degrees in one frame).
   */
  function legsOffHide(dt, st, spine) {
    if (spine && dismountOf(st)) {
      for (const side of SIDES) {
        clearHide(spine, footT[side], CONV.ankleH);
        landT[side].copy(footT[side]);
        landP[side] = footPitch[side];
      }
      landB = 1;
      landNew = true;
      return;
    }
    if (landB <= 0) return;
    if (st.mode !== 'foot') {
      landB = 0;
      return;
    }
    if (landNew) {
      landNew = false;
      for (const side of SIDES) {
        landT[side].sub(footT[side]);
        landP[side] -= footPitch[side];
      }
    }
    landB = Math.max(0, landB - dt / 0.2);
    const e = landB * landB * (3 - 2 * landB);
    for (const side of SIDES) {
      footT[side].addScaledVector(landT[side], e);
      footPitch[side] += landP[side] * e;
    }
  }

  /** Apply the smoothed pose to the bones, solving the legs onto the ground. */
  function applyPose(dt, st, info) {
    if (!poseInit) {
      smoothPose.set(target);
      poseInit = true;
    }
    // Gait-driven channels reach the bones at full size: 45/s while moving, 14/s at rest.
    const k = damp(CONV.smooth + 31 * moveW, dt);
    for (let i = 0; i < NCH; i++) smoothPose[i] = i < SMOOTHED ? smoothPose[i] + (target[i] - smoothPose[i]) * k : target[i];
    const P = smoothPose;
    const pel = B.pelvis;

    // Foot targets (rig space): the feet (world-locked when planted) on the ground layer,
    // the channels of the air, ride, mount and overlay layers for the rest.
    let lowest = 0;
    let anyPlanted = false;
    for (const side of SIDES) {
      const R = side > 0;
      const gk = P[R ? CH.gndR : CH.gndL];
      const ng = 1 - gk;
      const fr = footRig[side];
      const cp = P[R ? CH.toeR : CH.toeL];
      const pc = ng > 1e-3 ? cp / ng : 0;
      const piv = pc < 0 ? 0.14 * Math.sin(-pc) : 0.06 * Math.sin(pc);
      const T = footT[side];
      T.set(P[R ? CH.fRx : CH.fLx], ng * CONV.ankleH + P[R ? CH.fRy : CH.fLy] + ng * piv, P[R ? CH.fRz : CH.fLz]);
      footPitch[side] = cp;
      footYaw[side] = -side * 0.07 * ng;
      footN[side].set(0, 1, 0);
      if (gk > 0.001) {
        T.x += gk * fr.x;
        T.y += gk * fr.y;
        T.z += gk * fr.z;
        footPitch[side] += gk * fr.pitch;
        footYaw[side] += gk * fr.yaw;
        footN[side].lerp(fr.n, gk).normalize();
        if (fr.planted) {
          anyPlanted = true;
          if (fr.g * gk < lowest) lowest = fr.g * gk;
        }
      }
    }
    // v3-rider: riding, the boots stay on two spots of the pad and turn with it.
    const spine = rideSpine(st);
    if (spine && holdW > 0.001) {
      const e = holdW * holdW * (3 - 2 * holdW);
      for (const side of SIDES) {
        padPoint(spine, BOOTS[side].x, BOOTS[side].z, bootT, bootN);
        bootT.applyMatrix4(rigWorldInv);
        bootN.applyQuaternion(rigQWorldInv);
        bootT.addScaledVector(bootN, CONV.ankleH);
        footT[side].lerp(bootT, e);
        footN[side].lerp(bootN, e).normalize();
        footPitch[side] *= 1 - e;
        footYaw[side] += (-side * 0.16 - footYaw[side]) * e;
      }
    }
    legsOffHide(dt, st, spine);
    // In flight the pelvis keeps the last stance's ground.
    if (anyPlanted) lowestHold = lowest;
    else lowest = lowestHold;
    // A gait swing landing lower (downhill) takes the pelvis down with it over its second
    // half, so the strike does not ask the clamp for a 10 cm drop at once (down a steep slope
    // from the lift on: the first step of a start fell 4.5 cm in 4 frames).
    const w0 = 0.5 - 0.5 * smoothstep(0.05, 0.25, -riseS);
    for (const side of SIDES) {
      const fr = footRig[side];
      if (!fr.swing || fr.w <= w0) continue;
      const gk = P[side > 0 ? CH.gndR : CH.gndL];
      const g1 = fr.g1 * gk;
      if (g1 < lowest) lowest += (g1 - lowest) * smoothstep(w0, 1, fr.w);
    }
    // The pelvis follows the lowest planted foot down a slope, eased (no step in height).
    if (!poseInitLow) {
      lowestS = lowest;
      poseInitLow = true;
    }
    lowestS += (lowest - lowestS) * damp(18, dt);
    pel.position.set(P[CH.pelX], CONV.pelvisY + P[CH.pelY] + lowestS, P[CH.pelZ]);
    if (spine && dismountOf(st)) clearHide(spine, pel.position, 0.17);
    setEuler(pel, P[CH.pelPitch], P[CH.pelYaw], P[CH.pelRoll], 'YXZ');
    // Solved height (section 7): no planted leg is asked to be longer than LEG.max. A foot
    // late in its stance that would need more than 2 cm leaves the ground instead (at 30 fps
    // the last stance frame dropped the pelvis 8 cm for one frame); what remains is eased at
    // 0.6 m/s so the pelvis never jumps.
    let drop = 0;
    for (const side of SIDES) {
      const R = side > 0;
      if (P[R ? CH.gndR : CH.gndL] < 0.5) continue;
      // A foot about to land asks too, more and more: the pelvis is down when it strikes and
      // not a frame later.
      const landing = footRig[side].planted ? 1 : footRig[side].swing ? smoothstep(0.7, 1, footRig[side].w) : 0;
      if (landing <= 0) continue;
      const hip = R ? B.hipR : B.hipL;
      hipPos.copy(hip.position).applyQuaternion(pel.quaternion).add(pel.position);
      const T = footT[side];
      const dh = Math.hypot(hipPos.x - T.x, hipPos.z - T.z);
      const top = T.y + Math.sqrt(Math.max(0, LEG.max * LEG.max - Math.min(dh, LEG.max) ** 2));
      let need = hipPos.y - top;
      // Late in the stance he goes further up on the ball of the foot before the pelvis gives:
      // the clamp dipped it 1 to 2 cm for the one frame before the foot left (a kick on rock and
      // when a walk became a run). The gain is near linear in the angle: one secant step.
      const sp = landing < 1 ? 0 : feetM.feet[side].sp;
      if (need > 0 && sp > 0.55 && footPitch[side] < 0) {
        const p0 = footPitch[side];
        const fx = -Math.sin(footYaw[side]);
        const fz = -Math.cos(footYaw[side]);
        rollAnkle(p0, rollA);
        const try1 = 0.15;
        rollAnkle(p0 - try1, rollB);
        const d1 = Math.hypot(hipPos.x - T.x - fx * (rollB.x - rollA.x), hipPos.z - T.z - fz * (rollB.x - rollA.x));
        const n1 = hipPos.y - (T.y + rollB.y - rollA.y + Math.sqrt(Math.max(0, LEG.max * LEG.max - Math.min(d1, LEG.max) ** 2)));
        const gain = (need - n1) / try1;
        if (gain > 0.02) {
          const dp = Math.min(need / gain, 0.35 * smoothstep(0.55, 0.8, sp), Math.max(0, p0 + 1.4));
          rollAnkle(p0 - dp, rollB);
          T.x += fx * (rollB.x - rollA.x);
          T.z += fz * (rollB.x - rollA.x);
          T.y += rollB.y - rollA.y;
          footPitch[side] = p0 - dp;
          need = Math.max(0, need - gain * dp);
        }
      }
      // (Not when that would leave him in the air at a walk: then up to 5 cm of drop is eased.)
      const other = feetM.feet[-side].mode === STANCE;
      if (landing < 1) need *= landing;
      else if (need > (other ? 0.02 : 0.05) && !preview && feetM.feet[side].sp > 0.7 && liftFoot(feetM, feetIn, gaitP, side)) {
        footRig[side].planted = false;
        footRig[side].swing = true;
        continue;
      }
      if (need > drop) drop = need;
    }
    drop = Math.min(drop, 0.2);
    const dropRate = 0.6 * Math.max(dt, 1e-3);
    // ... and starts and ends softly (12 m/s^2).
    const dropAcc = 12 * dt * dt;
    // (No time, no way: on a held clock the last speed carried the hips 14 cm down.)
    if (dt > 0) {
      dropV = clamp(clamp(drop - dropS, -dropRate, dropRate), dropV - dropAcc, dropV + dropAcc);
      dropS += dropV;
    }
    if (dropS <= 0) {
      dropS = 0;
      dropV = 0;
    }
    pel.position.y -= dropS + Math.min(dropS, 0.002);
    // v3-rider: a leg never has to be longer than it is, so the boots stay down: the hips give.
    if (spine && holdW > 0.001) {
      let over = 0;
      for (const side of SIDES) {
        const hip = side > 0 ? B.hipR : B.hipL;
        hipPos.copy(hip.position).applyQuaternion(pel.quaternion).add(pel.position);
        const T = footT[side];
        const dh = Math.min(LEG.max - 0.05, Math.hypot(hipPos.x - T.x, hipPos.z - T.z));
        // Eased in over the last 3 cm: a leg that locks and lets go turns the knee 13 degrees a frame.
        const d = hipPos.y - T.y - Math.sqrt(LEG.max * LEG.max - dh * dh);
        over = Math.max(over, 0.5 * (d + Math.sqrt(d * d + 0.0009)));
      }
      pel.position.y -= over * holdW;
    }
    // A walk asks the stance leg for its full reach at mid-stance (up to 3 cm, by design).
    clampRun = drop > 0.03 ? clampRun + 1 : 0;
    if (clampRun > 3 && ctx.debug && !clampLogged) {
      clampLogged = true;
      ctx.debug.motionClamp = { drop, vg, frames: clampRun };
    }
    setEuler(B.spine, P[CH.spPitch], P[CH.spYaw] - P[CH.pelYaw] * 0.5, P[CH.spRoll], 'YXZ');
    setEuler(B.chest, P[CH.chPitch], P[CH.chYaw], P[CH.chRoll], 'YXZ');
    // On the move the head is carried back over the shoulders, chin in, the face still level.
    const poise = moveW * Math.max(0, 1 - airW - rideW - mountW);
    B.neck.position.z = 0.004 * poise;
    setEuler(B.neck, P[CH.nkPitch] + 0.06 * poise + P[CH.hdPitch] * 0.35, P[CH.hdYaw] * 0.4, 0, 'YXZ');
    setEuler(B.head, P[CH.hdPitch] * 0.65 - 0.06 * poise, P[CH.hdYaw] * 0.6, P[CH.hdRoll], 'YXZ');
    const br = P[CH.breath];
    const brA = 0.004 + 0.007 * exertion;
    // Moving, the shoulders sit low and back, and each blade slides with its arm.
    for (const side of SIDES) {
      const sh = side > 0 ? B.shoulderR : B.shoulderL;
      const a = blade[side] * poise;
      sh.position.set(side * (0.205 + 0.004 * poise - 0.004 * a), 0.13 + brA * br - 0.008 * poise + 0.004 * Math.abs(a), 0.01 + 0.006 * poise - 0.012 * a);
    }
    // Arms: twist (Y), swing (X), abduction (Z, mirrored for the left).
    setEuler(B.shoulderR, P[CH.shRp], P[CH.shRy], P[CH.shRr], 'ZXY');
    setEuler(B.shoulderL, P[CH.shLp], -P[CH.shLy], -P[CH.shLr], 'ZXY');
    setEuler(B.elbowR, P[CH.elR], 0, 0, 'XYZ');
    setEuler(B.elbowL, P[CH.elL], 0, 0, 'XYZ');
    setEuler(B.wristR, P[CH.wrRp], 0, P[CH.wrRr], 'XYZ');
    setEuler(B.wristL, P[CH.wrLp], 0, -P[CH.wrLr], 'XYZ');

    // Legs.
    for (const side of SIDES) {
      const fr = footRig[side];
      const gk = P[side > 0 ? CH.gndR : CH.gndL];
      footOrientation(side, footN[side], footPitch[side], footYaw[side], footQ);
      // The folded shin swings a little wider, clear of the cloak.
      solveLeg(side, footT[side], footQ, 0.12 + (fr.swing ? 0.1 * gaitP.r * gk * smoothstep(0, 0.2, fr.w) : 0));
    }
    // Hand targets (another track's two-handed grip): two-bone arm solve to world points.
    handW = clamp(handW + (handOn[-1] || handOn[1] ? dt / 0.25 : -dt / 0.25), 0, 1);
    if (handW > 0.001) {
      for (const side of SIDES) if (handOn[side]) solveArm(side, handT[side], handW * handW * (3 - 2 * handW));
    }

    // Horn swap between the pack and the hand, 0.25 s into the raise.
    const inHand = hornW > 0.7;
    if (hornW > 0.001) placeHorn(hornW * hornW * (3 - 2 * hornW), inHand);
    else {
      B.hornHand.position.set(0, 0, 0);
      B.hornHand.quaternion.identity();
    }
    B.hornHand.scale.setScalar(inHand ? 1 : 1e-4);
    B.hornPack.scale.setScalar(inHand ? 1e-4 : 1);

    // Fingers: a relaxed hang that sways a little, a fist on the rope while riding, and a
    // grip on the horn.
    // Half closed at a walk, loose fists at a run.
    const close = clamp(0.24 + 0.03 * Math.sin(clock * 0.9) * (1 - moveW) + moveW * lerp(0.18, 0.56, gaitP.r), 0, 1);
    for (const side of SIDES) {
      const grip = Math.max(gripW, side > 0 ? hornW : 0, ctx.systems.call?.fist?.() ?? 0); // v2-callride: closed fists for the stomping call
      const c = close + (1 - close) * grip;
      B[side > 0 ? 'fingerR' : 'fingerL'].rotation.set(0, 0, -side * 1.15 * c);
      B[side > 0 ? 'fingerMidR' : 'fingerMidL'].rotation.set(0, 0, -side * 1.35 * c);
      B[side > 0 ? 'thumbR' : 'thumbL'].rotation.set(-0.45 * c, 0, -side * 0.4 * c);
    }
    // Wear: goggles down and the veil up over the mouth while riding and in storms.
    // Wear: goggles over the eyes while riding and in storms; the cowl raised with the face
    // wrap in storms (the hood hides the hair and the bunched cowl).
    const gogOn = gogW > 0.5;
    const cowlOn = cowlW > 0.5;
    B.gogEyes.scale.setScalar(gogOn ? 1 : 1e-4);
    B.gogBrow.scale.setScalar(gogOn ? 1e-4 : 1);
    meshOf.hood.visible = cowlOn;
    meshOf.cowl.visible = !cowlOn;
    // (v2/face: under the hood the hair stays, as its own pressed and clipped geometry; head.js.)
    meshOf.hair.userData.hood = cowlOn;
    meshOf.hair.visible = !lodFar && (!cowlOn || meshOf.hair.userData.hoodReady === true);
    // Handhold rope: each strand from the saddle ring to its fist.
    for (const side of SIDES) {
      const rb = B[side > 0 ? 'ropeR' : 'ropeL'];
      if (gripW < 0.5 || ctx.systems.rideRig) { // v2-callride: the reins replace the handhold strands
        rb.scale.setScalar(1e-4);
        continue;
      }
      const wr = side > 0 ? B.wristR : B.wristL;
      wr.updateWorldMatrix(true, false);
      v1.set(-side * 0.012, -0.075, 0).applyMatrix4(wr.matrixWorld);
      toRig(v1, v1).sub(rb.position);
      const d = v1.length();
      rb.quaternion.setFromUnitVectors(Y_AXIS, v1.multiplyScalar(1 / Math.max(d, 1e-4)));
      rb.scale.set(1, d, 1);
    }
  }

  /**
   * Two-bone arm solve from the shoulder to a world point (wrist), elbow out and down;
   * blended over the channel pose by `w`.
   * @param {number} side @param {THREE.Vector3} P world point @param {number} w
   */
  function solveArm(side, P, w) {
    const sh = side > 0 ? B.shoulderR : B.shoulderL;
    const el = side > 0 ? B.elbowR : B.elbowL;
    B.chest.updateWorldMatrix(true, false);
    sh.updateMatrixWorld(true);
    qb.setFromRotationMatrix(B.chest.matrixWorld);
    v1.setFromMatrixPosition(sh.matrixWorld);
    dvec.subVectors(P, v1);
    const D = dvec.length();
    const sol = twoBoneAngles(0.29, 0.26, D / rig.scale.x, ik);
    dvec.multiplyScalar(1 / Math.max(D, 1e-5));
    pole.set(side, -0.7, 0.25).applyQuaternion(qb);
    pole.addScaledVector(dvec, -pole.dot(dvec));
    if (pole.lengthSq() < 1e-6) pole.set(side, 0, 0);
    pole.normalize();
    tdir.copy(dvec).multiplyScalar(Math.cos(sol.hip)).addScaledVector(pole, Math.sin(sol.hip)).normalize();
    ay.copy(tdir).negate();
    az.copy(pole).addScaledVector(tdir, -pole.dot(tdir)).normalize();
    ax.crossVectors(ay, az).normalize();
    az.crossVectors(ax, ay).normalize();
    basis.makeBasis(ax, ay, az);
    thighQ.setFromRotationMatrix(basis);
    qb.invert();
    armQ.multiplyQuaternions(qb, thighQ);
    sh.quaternion.slerp(armQ, w);
    armQ.setFromAxisAngle(X_AXIS, sol.knee);
    el.quaternion.slerp(armQ, w);
  }

  /**
   * Horn raise: the horn's mouthpiece sits at the lips, heading forward and a little up and
   * curling up and out to the right; the right arm reaches its grip with two-bone IK.
   * @param {number} hw blend 0..1
   * @param {boolean} inHand whether the hand copy is shown
   */
  function placeHorn(hw, inHand) {
    B.head.updateWorldMatrix(true, false);
    B.shoulderR.updateMatrixWorld(true);
    qa.setFromRotationMatrix(B.head.matrixWorld);
    hX.set(0, 0.17, -1).normalize().applyQuaternion(qa);
    hY.set(1, 0.8, 0).normalize().applyQuaternion(qa);
    hY.addScaledVector(hX, -hY.dot(hX)).normalize();
    hZ.crossVectors(hX, hY);
    hornM.makeBasis(hX, hY, hZ);
    v1.set(0, 0.015, -0.118).applyMatrix4(B.head.matrixWorld);
    hornM.setPosition(v1);
    // The wrist sits under the grip, 28% along the horn.
    hornPoint(0.28, v2).applyMatrix4(hornM);
    v2.y -= 0.075;
    v2.addScaledVector(hX, -0.03);
    // Two-bone IK from the shoulder, elbow out to the side and down.
    qb.setFromRotationMatrix(B.chest.matrixWorld);
    v1.setFromMatrixPosition(B.shoulderR.matrixWorld);
    dvec.subVectors(v2, v1);
    const D = dvec.length();
    const sol = twoBoneAngles(0.29, 0.26, D, ik);
    dvec.multiplyScalar(1 / Math.max(D, 1e-5));
    pole.set(1, -0.7, 0.25).applyQuaternion(qb);
    pole.addScaledVector(dvec, -pole.dot(dvec));
    if (pole.lengthSq() < 1e-6) pole.set(1, 0, 0);
    pole.normalize();
    tdir.copy(dvec).multiplyScalar(Math.cos(sol.hip)).addScaledVector(pole, Math.sin(sol.hip)).normalize();
    ay.copy(tdir).negate();
    az.copy(pole).addScaledVector(tdir, -pole.dot(tdir)).normalize();
    ax.crossVectors(ay, az).normalize();
    basis.makeBasis(ax, ay, az);
    thighQ.setFromRotationMatrix(basis);
    qb.invert();
    footQ.multiplyQuaternions(qb, thighQ);
    B.shoulderR.quaternion.slerp(footQ, hw);
    footQ.setFromAxisAngle(X_AXIS, sol.knee);
    B.elbowR.quaternion.slerp(footQ, hw);
    if (!inHand) return;
    B.shoulderR.updateMatrixWorld(true);
    hornLocal.copy(B.wristR.matrixWorld).invert().multiply(hornM);
    hornLocal.decompose(B.hornHand.position, B.hornHand.quaternion, v1);
  }

  /**
   * Place and tilt the rider. While mounting or riding, ride.js writes the seat point
   * (`saddle + saddleUp * 0.9`) into `state.player.position` and the facing into
   * `state.player.yaw` every frame; the rider follows them exactly. Convention: the rider's
   * origin is the saddle surface point (seat minus 0.9 m along saddleUp); the kneeling
   * pose puts knees and insteps on that plane. The rig tilt comes from `state.ride.quat`
   * (WP1's saddle frame with lean) when present, else from `state.worm.saddleUp`.
   */
  function updateRigFrame(dt, st) {
    const mode = preview?.mode ?? st.mode;
    const live = !preview && (mode === 'riding' || mode === 'mounting');
    if (live) {
      const w = st.worm;
      const p = st.player;
      const off = dismountOf(st); // v2-play: on the way down the boots follow the hide
      if (off) root.position.copy(off.root);
      else if (mode === 'riding' && w) saddleOrigin(p.position, w.saddleUp, root.position);
      else root.position.copy(p.position);
      root.rotation.set(0, p.yaw, 0);
      const rq = st.ride?.quat;
      if (rq) upLocal.copy(Y_AXIS).applyQuaternion(rq);
      else upLocal.copy(mode === 'riding' && w ? w.saddleUp : Y_AXIS);
      upLocal.applyQuaternion(qa.copy(root.quaternion).invert()).normalize();
      rigTargetQ.setFromUnitVectors(Y_AXIS, upLocal);
    } else {
      rigTargetQ.identity();
    }
    // Getting off he turns with the hide's slope: a late tilt put his legs into it.
    rig.quaternion.slerp(rigTargetQ, damp(live && dismountOf(st) ? 30 : 10, dt));
    seatOnPad(dt, st);
  }

  /**
   * v3-rider: riding, the rig stands on the drawn pad and turns with it exactly (yaw, pitch and
   * roll, no lag); what lags is the body above the boots (rideRig/rideSway.js). Blended in over
   * the last of the mount's flight and out over the first step of the way down.
   */
  function seatOnPad(dt, st) {
    const spine = rideSpine(st);
    const off = dismountOf(st);
    if (!spine) seatW = 0;
    else if (st.mode === 'mounting') seatW = smoothstep(0.75, 1, st.ride?.mountT ?? 0);
    else seatW = off ? 1 - smoothstep(0, 0.26, off.k) : 1;
    // A fresh pose (first frame, load) stands at once; a mount puts the boots down in 0.2 s.
    if (!spine || st.mode !== 'riding') holdW = 0;
    else if (off) holdW = Math.min(holdW, 1 - smoothstep(0, 0.2, off.k));
    else holdW = poseInit ? Math.min(1, holdW + dt / 0.2) : 1;
    if (seatW <= 0) return;
    const w = st.worm;
    padPoint(spine, 0, 0, seatP);
    seatY.copy(w.saddleUp).normalize();
    seatZ.copy(w.saddleFwd).negate();
    seatX.crossVectors(seatY, seatZ).normalize();
    seatZ.crossVectors(seatX, seatY).normalize();
    seatQ.setFromRotationMatrix(basis.makeBasis(seatX, seatY, seatZ));
    // Off the pad he follows his own way down (ride.js keeps it on the drawn hide).
    if (!off) root.position.lerp(seatP, seatW);
    qa.multiplyQuaternions(root.quaternion, rig.quaternion).slerp(seatQ, seatW);
    // The root keeps the yaw (cape, shadows and prints read it), the rig the rest.
    v1.set(0, 0, -1).applyQuaternion(qa);
    root.rotation.set(0, Math.atan2(-v1.x, -v1.z), 0);
    rig.quaternion.copy(root.quaternion).invert().multiply(qa);
  }

  function updateFrames() {
    root.updateMatrix();
    if (root.parent) root.parent.updateWorldMatrix(true, false);
    root.matrixWorld.multiplyMatrices(root.parent ? root.parent.matrixWorld : IDENTITY, root.matrix);
    rig.updateMatrix();
    rigWorld.multiplyMatrices(root.matrixWorld, rig.matrix);
    rigWorldInv.copy(rigWorld).invert();
    root.getWorldQuaternion(rootQ);
    rigQWorld.multiplyQuaternions(rootQ, rig.quaternion);
    rigQWorldInv.copy(rigQWorld).invert();
  }

  // ---------------------------------------------------------------------------------------
  /** Light direction (toward the light), its colour and the sky light, from the sky system. */
  function readLight() {
    const sky = ctx.systems?.world?.sky;
    const sun = sky?.sun;
    if (sun) {
      lightDir.subVectors(sun.position, sun.target.position).normalize();
      lightCol.copy(sun.color).multiplyScalar(sun.intensity);
    } else {
      lightDir.copy(ctx.world.sunDir).normalize();
      lightCol.copy(ctx.world.sunColor);
    }
    const hemi = sky?.hemi;
    if (hemi) {
      skyCol.copy(hemi.color).multiplyScalar(hemi.intensity);
      gndCol.copy(hemi.groundColor).multiplyScalar(hemi.intensity);
    }
    // Light bounced up from the sand round him (sunlit unless he stands in terrain shade)
    // and the sky colour, for the ambient lift and rim of the leathers and cloth.
    const sh = mats.shared;
    if (ctx.world.atmo) {
      // Integration (wp/lighting): hemi.groundColor is already the sand's bounce irradiance
      // (sun and sky on the sand, bible Table 1A), so the sun is not added a second time;
      // terrain shade still cuts its sunlit share.
      sh.uCBounce.value.copy(gndCol).multiplyScalar(0.5 * (0.35 + 0.65 * sunVis));
    } else {
      sh.uCBounce.value.copy(gndCol).multiplyScalar(0.5);
      const kb = 0.13 * Math.max(0, lightDir.y) * (0.25 + 0.75 * sunVis);
      sh.uCBounce.value.r += lightCol.r * kb;
      sh.uCBounce.value.g += lightCol.g * kb;
      sh.uCBounce.value.b += lightCol.b * kb;
    }
    sh.uCSky.value.copy(skyCol);
  }

  /**
   * How much of the sun reaches the Caller (0 in terrain shade): a march through the
   * heightfield toward the light from his hip and his head, over the sun shadow's range,
   * re-taken after half a metre of travel or a turn of the light, eased over time.
   */
  const visCache = { x: Infinity, z: Infinity, lx: 0, ly: 0, lz: 0, v: 1 };
  function sunVisibility(dt) {
    const x = root.position.x;
    const z = root.position.z;
    if (Math.hypot(x - visCache.x, z - visCache.z) > 0.5 || Math.abs(lightDir.x - visCache.lx) + Math.abs(lightDir.y - visCache.ly) + Math.abs(lightDir.z - visCache.lz) > 0.01) {
      visCache.x = x;
      visCache.z = z;
      visCache.lx = lightDir.x;
      visCache.ly = lightDir.y;
      visCache.lz = lightDir.z;
      const range = ctx.quality?.shadowRange ?? 200;
      let lit = 0;
      for (const h of [0.5, 1.5]) {
        const y0 = root.position.y + h;
        let blocked = lightDir.y <= 0;
        for (let i = 0; i < 48 && !blocked; i++) {
          const d = 1.5 * Math.pow(range / 1.5, i / 47);
          const qx = x + lightDir.x * d;
          const qz = z + lightDir.z * d;
          if (ctx.world.heightAt(qx, qz) > y0 + lightDir.y * d) blocked = true;
        }
        if (!blocked) lit += 0.5;
      }
      visCache.v = lit;
    }
    sunVis += (visCache.v - sunVis) * Math.min(1, dt * 4);
    if (!Number.isFinite(sunVis)) sunVis = 1;
    return sunVis;
  }

  /**
   * On foot: render the own shadow and lay the ground decal. Riding, or beyond 25 m: the sun
   * shadow map takes the Caller (it falls on the Waker), and the own map, when on, still gives
   * the self-shadowing. On Low and Medium the own map is refreshed every other frame; between
   * passes its lookups follow the body's movement.
   */
  function updateShadows(st, info, seen, far, dt) {
    const onFoot = info.onFoot;
    const useOwn = selfShadowOn && seen && !far && lightDir.y > -0.05;
    const justOn = useOwn && !selfShadow.enabled;
    selfShadow.enabled = useOwn;
    // Body realism item 4: off sand (rock, salt) the Caller casts into the sun's cascades so
    // rocks and props receive him, and the decal's projected shadow is off there.
    const castSun = !onFoot || !useOwn || !surfaceSand(st);
    if (castSun !== castingSun) {
      castingSun = castSun;
      for (const m of sunCasters) m.castShadow = castSun;
    }
    shadowHints.moving = castSun;
    shadowTick++;
    const preset = ctx.quality?.preset ?? 'medium';
    const halfRate = (preset === 'low' || preset === 'medium') && dt < 0.025;
    const slow = info.speed < 1 && !preview && rig.quaternion.w > 0.9999;
    if (useOwn && ((!slow && !halfRate) || shadowTick % 2 === 0 || justOn)) {
      const t = ctx.debug ? performance.now() : 0;
      B.spine.getWorldPosition(v1);
      // Close up (previews, the head views) the full parts cast; at game-camera distance the
      // reduced ones do (scale/perf).
      const lodPass = !preview && camDist2 > RIDER_LOD.near * RIDER_LOD.near;
      selfShadow.render(root, lodPass ? lodShadowMeshes : shadowMeshes, v1, lightDir, lodPass ? RIDER_LOD_LAYER : 0);
      shadowAt.copy(root.position);
      if (ctx.debug) api.stats.ownPass = performance.now() - t;
    } else if (useOwn) {
      selfShadow.shift(v1.subVectors(root.position, shadowAt));
      if (ctx.debug) api.stats.ownPass = 0;
    }
    ground.mesh.visible = onFoot;
    if (!onFoot) return;
    const u = ground.uniforms;
    u.uSunC.value.copy(lightCol);
    u.uSkyC.value.copy(skyCol);
    u.uGndC.value.copy(gndCol);
    u.uProj.value = useOwn && surfaceSand(st) ? 1 : 0;
    u.uSunVis.value = sunVisibility(dt);
    ground.layout(groundY, root.position.x, root.position.z, lightDir, useOwn);
    // Contact occlusion: body and each boot's sole (heel to toe), fading with height.
    const gy = groundY(root.position.x, root.position.z);
    B.pelvis.getWorldPosition(v1);
    u.uBody.value.set(v1.x, gy, v1.z, 0.42 * clamp(1 - (v1.y - gy - 0.7) / 1.2, 0, 1));
    for (let k = 0; k < 2; k++) {
      const an = k === 0 ? B.ankleL : B.ankleR;
      v1.set(0, -0.07, 0.06).applyMatrix4(an.matrixWorld);
      v2.set(0, -0.07, -0.17).applyMatrix4(an.matrixWorld);
      const h = Math.min(v1.y - groundY(v1.x, v1.z), v2.y - groundY(v2.x, v2.z));
      const kk = 0.7 * clamp(1 - h / 0.3, 0, 1);
      u.uFootA.value[k].set(v1.x, v1.y, v1.z, kk);
      u.uFootB.value[k].set(v2.x, v2.y, v2.z, 0);
    }
  }

  /** Environment light for metals and gloss follows the sky (rebuilt as the sun moves). */
  function updateEnv() {
    const sky = ctx.systems?.world?.sky;
    if (!sky) return;
    const d = lightDir.distanceToSquared(envState.dir) + Math.abs(lightCol.r - envState.col.r) * 0.1 + Math.abs(skyCol.b - envState.sky.b) * 0.1;
    if (d < 0.0004) return;
    envState.dir.copy(lightDir);
    envState.col.copy(lightCol);
    envState.sky.copy(skyCol);
    envOpts.sky.copy(skyCol).multiplyScalar(0.8);
    envOpts.horizon.copy(ctx.world.fogColor);
    envOpts.ground.copy(gndCol).multiplyScalar(0.8);
    envOpts.sun.copy(lightDir);
    envOpts.sunColor.copy(lightCol).multiplyScalar(0.25);
    writeEnv(mats.env, envOpts);
  }

  // ---------------------------------------------------------------------------------------
  // Cloth rig.
  const pinTmp = new THREE.Vector3();
  const gndCache = { x: Infinity, z: Infinity, y: 0, nx: 0, ny: 1, nz: 0 };
  const clothRider = {
    object3d: root,
    sockets,
    materials: { sashTail: mats.sashTail, cloak: mats.cloak },
    tints: { sash: COLORS.sash, cloak: COLORS.cloak, lining: COLORS.cloakLining },
    /** Cloak colour at grid (v, u) and rest point, for the simulated mesh's vertex colours. */
    cloakColor: (v, u, x, y, z, out) => cloakColor(v, u, x, y, z, out),
    /** World anchor of cloak column c of `cols` on the current pose (skinned like the yoke). */
    cloakAnchor(c, cols, out, r, rows = 1) {
      const e = pinInfo(cols, rows)[r ?? rows - 1][c].entries;
      out.set(0, 0, 0);
      for (let k = 0; k < e.length; k++) {
        pinTmp.copy(e[k].local).applyMatrix4(e[k].b.matrixWorld);
        out.addScaledVector(pinTmp, e[k].w);
      }
      return out;
    },
    /** World rest point of cloak particle (c, r) on the current root placement. */
    cloakRest(c, r, cols, rows, out) {
      cloakRestRig(c, r, cols, rows, out);
      return out.applyMatrix4(rigWorld);
    },
    /** Body axis (pelvis) and facing, world, for the cloak's keep-behind constraint. */
    bodyAxis(out) {
      const pe = B.pelvis.matrixWorld.elements;
      const e = root.matrixWorld.elements;
      const fl = Math.hypot(e[8], e[10]) || 1;
      out.x = pe[12];
      out.z = pe[14];
      out.fx = -e[8] / fl;
      out.fz = -e[10] / fl;
      return out;
    },
    /** 1 on foot, where only a breeze moves the cloth; the Waker's slipstream carries more. */
    onFoot: () => (preview?.mode ?? ctx.state.mode) === 'foot' || (preview && !preview.mode),
    fillColliders(spheres, capsules) {
      const e = (b) => b.matrixWorld.elements;
      const pe = e(B.pelvis);
      const sph = (slot, x, y, z, r) => {
        spheres[slot * 4] = x;
        spheres[slot * 4 + 1] = y;
        spheres[slot * 4 + 2] = z;
        spheres[slot * 4 + 3] = r;
      };
      // Seat and hips (with the belt and pouches) as three spheres hugging the body, so the
      // cloak rests on them instead of standing off the back.
      v1.set(0, -0.01, 0.02).applyMatrix4(B.pelvis.matrixWorld);
      sph(SPHERE.pelvis, v1.x, v1.y, v1.z, 0.13);
      v1.set(-0.085, -0.03, 0.014).applyMatrix4(B.pelvis.matrixWorld);
      sph(SPHERE.hipL, v1.x, v1.y, v1.z, 0.148);
      v1.set(0.085, -0.03, 0.014).applyMatrix4(B.pelvis.matrixWorld);
      sph(SPHERE.hipR, v1.x, v1.y, v1.z, 0.148);
      // The horn's bell on the back (outside the cloak, so not a cloak collider).
      v1.set(-0.16, 1.27 - Y.chest, 0.17).applyMatrix4(B.chest.matrixWorld);
      sph(SPHERE.pack, v1.x, v1.y, v1.z, 0.05);
      // The tether coil on the right hip.
      v1.set(0.19, 0.905 - Y.pelvis, 0.07).applyMatrix4(B.pelvis.matrixWorld);
      sph(SPHERE.coil, v1.x, v1.y, v1.z, 0.068);
      const cap = (slot, a, b, r) => {
        const o = slot * 7;
        capsules[o] = a.x; capsules[o + 1] = a.y; capsules[o + 2] = a.z;
        capsules[o + 3] = b.x; capsules[o + 4] = b.y; capsules[o + 5] = b.z;
        capsules[o + 6] = r;
      };
      // The torso as two capsules side by side: wide across, shallow front to back.
      v1.set(-0.045, 0.06, 0.0).applyMatrix4(B.pelvis.matrixWorld);
      v2.set(-0.045, 0.12, 0.0).applyMatrix4(B.chest.matrixWorld);
      cap(CAPSULE.torso, v1, v2, 0.116);
      v1.set(0.045, 0.06, 0.0).applyMatrix4(B.pelvis.matrixWorld);
      v2.set(0.045, 0.12, 0.0).applyMatrix4(B.chest.matrixWorld);
      cap(CAPSULE.torso2, v1, v2, 0.116);
      for (const side of SIDES) {
        const R = side > 0;
        v1.setFromMatrixPosition((R ? B.hipR : B.hipL).matrixWorld);
        v2.setFromMatrixPosition((R ? B.kneeR : B.kneeL).matrixWorld);
        cap(R ? CAPSULE.thighR : CAPSULE.thighL, v1, v2, 0.084);
        v1.set(0, -0.05, -0.04).applyMatrix4((R ? B.hipR : B.hipL).matrixWorld);
        v2.set(0, 0.0, -0.045).applyMatrix4((R ? B.kneeR : B.kneeL).matrixWorld);
        cap(R ? CAPSULE.thighFrontR : CAPSULE.thighFrontL, v1, v2, 0.08);
        v1.setFromMatrixPosition((R ? B.kneeR : B.kneeL).matrixWorld);
        // To the heel (v2-motion 14.3): the heel kicked up behind pushes the cloak out.
        v2.set(0, -0.06, 0.075).applyMatrix4((R ? B.ankleR : B.ankleL).matrixWorld);
        cap(R ? CAPSULE.shinR : CAPSULE.shinL, v1, v2, 0.072);
        // Arms: the cloak lies over their backs and is pushed by every swing.
        v1.setFromMatrixPosition((R ? B.shoulderR : B.shoulderL).matrixWorld);
        v2.setFromMatrixPosition((R ? B.elbowR : B.elbowL).matrixWorld);
        cap(R ? CAPSULE.armR : CAPSULE.armL, v1, v2, 0.064);
        v1.copy(v2);
        v2.set(0, -0.09, 0).applyMatrix4((R ? B.wristR : B.wristL).matrixWorld);
        cap(R ? CAPSULE.foreR : CAPSULE.foreL, v1, v2, 0.056);
      }
    },
    groundPlane(out) {
      const st = ctx.state;
      const mode = preview?.mode ?? st.mode;
      const off = preview ? null : dismountOf(st); // v2-play: the hide under his boots on the way down
      if (off) {
        out.x = off.root.x;
        out.y = off.root.y;
        out.z = off.root.z;
        out.nx = off.up.x;
        out.ny = off.up.y;
        out.nz = off.up.z;
        return true;
      }
      // v2-callride: while mounting, the saddle plane only once the Caller is near it (from the sand far below it threw the cloak 24 m up)
      if (st.worm?.present && !preview && (mode === 'riding' || (mode === 'mounting' && root.position.distanceToSquared(st.worm.saddle) < 9))) {
        // v3-rider: the pad he stands on, which heaves; the rest saddle where there is no spine.
        const on = seatW > 0.5 ? root.position : st.worm.saddle;
        out.x = on.x;
        out.y = on.y;
        out.z = on.z;
        out.nx = st.worm.saddleUp.x;
        out.ny = st.worm.saddleUp.y;
        out.nz = st.worm.saddleUp.z;
        return true;
      }
      if (preview?.saddle) {
        // The debug stand-in saddle: its top surface under the rig.
        v1.set(0, 0, 0).applyMatrix4(rigWorld);
        out.x = v1.x;
        out.y = v1.y;
        out.z = v1.z;
        out.nx = 0;
        out.ny = 1;
        out.nz = 0;
        return true;
      }
      // The terrain under the Caller, resampled only after 15 cm of travel.
      const x = root.position.x;
      const z = root.position.z;
      if (Math.abs(x - gndCache.x) > 0.15 || Math.abs(z - gndCache.z) > 0.15) {
        ctx.world.normalAt(x, z, nrm);
        gndCache.x = x;
        gndCache.z = z;
        gndCache.y = groundY(x, z);
        gndCache.nx = nrm.x;
        gndCache.ny = nrm.y;
        gndCache.nz = nrm.z;
      }
      out.x = gndCache.x;
      out.y = gndCache.y;
      out.z = gndCache.z;
      out.nx = gndCache.nx;
      out.ny = gndCache.ny;
      out.nz = gndCache.nz;
      return true;
    },
    extraWind() {
      extra.x = 0;
      extra.y = 0;
      extra.z = 0;
      if (preview && preview.speed) {
        const yaw = root.rotation.y;
        extra.x = Math.sin(yaw) * preview.speed;
        extra.z = Math.cos(yaw) * preview.speed;
      }
      return extra;
    },
  };
  // Skinned meshes and sockets need world matrices before the cloth reads its rest shape.
  updateFrames();
  root.updateMatrixWorld(true);
  // v2/cape hook (H2): the simulated cape is a closed two-layer shell, so it draws front faces
  // only (no coplanar back faces), and its hem cut is antialiased by alpha to coverage.
  const cloakShell = mats.cloak.clone();
  cloakShell.onBeforeCompile = mats.cloak.onBeforeCompile;
  cloakShell.customProgramCacheKey = mats.cloak.customProgramCacheKey;
  Object.assign(cloakShell, { name: 'caller-cloak-shell', side: THREE.FrontSide, alphaToCoverage: true });
  clothRider.materials.cloak = cloakShell;
  const clothRig = createClothRig(ctx, clothRider, budget);
  for (const piece of clothRig.pieces) piece.mesh.mesh.name = 'caller-cloth';
  const slungGear = createSlungGear({ root, chest: B.chest, horn: B.hornPack, ...slung });

  // Debug stand-in for the Waker's saddle (preview `saddle: true`): a ridged slab of plates.
  let saddleProxy = null;
  // Everything drawn into the Caller's own shadow map (and the sun's while riding).
  const shadowMeshes = [];
  /** Small parts (goggles, lenses, rope) are left out of the shadow pass on Low; eyes always. */
  const SMALL_PARTS = new Set(['caller-brass', 'caller-lens', 'caller-rope']);
  // Depth materials for the alpha-tested parts, so their cut-outs cast the right shadow.
  const depthOf = (alphaMap, alphaTest) => new THREE.MeshBasicMaterial({ name: 'caller-shadow-depth-alpha', colorWrite: false, side: THREE.DoubleSide, alphaMap, alphaTest });
  const depthMats = new Map([
    [mats.hair, depthOf(mats.hair.alphaMap, 0.38)],
    [mats.cloak, depthOf(mats.cloak.alphaMap, 0.5)],
    [cloakShell, depthOf(mats.cloak.alphaMap, 0.5)], // v2/cape hook (H2)
    [mats.sashTail, depthOf(mats.sashTail.alphaMap, 0.5)],
  ]);
  // scale/perf: the own pass beyond close range and the sun's cascades take the reduced
  // parts plus the parts that have no reduced copy (hair, yoke, cloth, lens), all on
  // RIDER_LOD_LAYER; the full parts with a reduced copy never cast into the sun.
  const lodShadowMeshes = [];
  const sunCasters = [];
  const lodMeshSet = new Set(riderLod.pairs.map((p) => p.lod));
  const farMeshSet = new Set(riderLod.pairs.map((p) => p.far));
  const lodFullSet = new Set(riderLod.pairs.map((p) => p.full));
  // The sun's cascades must see the coarse casters' layer (world/shadows.js enables it too).
  ctx.systems?.world?.sky?.sun?.shadow?.camera?.layers.enable(RIDER_CAST_LAYER);
  const collectShadowMeshes = () => {
    const low = (ctx.quality?.preset ?? 'medium') === 'low';
    shadowMeshes.length = 0;
    lodShadowMeshes.length = 0;
    sunCasters.length = 0;
    root.traverse((o) => {
      if (!o.isMesh || o === saddleProxy || o.name === 'caller-eye') return;
      o.userData.depthMat = depthMats.get(o.material);
      const small = low && SMALL_PARTS.has(o.name.replace(/^caller-(lod|far)-/, 'caller-'));
      if (lodMeshSet.has(o)) {
        lodShadowMeshes.push(o);
        return;
      }
      if (farMeshSet.has(o)) {
        if (!small) sunCasters.push(o);
        else o.castShadow = false;
        return;
      }
      if (small) return;
      shadowMeshes.push(o);
      if (lodFullSet.has(o)) {
        o.castShadow = false;
        return;
      }
      o.layers.enable(RIDER_LOD_LAYER);
      lodShadowMeshes.push(o);
      sunCasters.push(o);
    });
  };
  collectShadowMeshes();
  let castingSun = null;
  /** Root position at the last own-shadow pass (lookups follow the body between passes). */
  const shadowAt = new THREE.Vector3();
  /** Share of the sun reaching the Caller (terrain shade), eased. */
  let sunVis = 1;
  let shadowTick = 0;
  /** The own shadow map (off only without a renderer, e.g. in tools). */
  let selfShadowOn = true;
  const lightDir = new THREE.Vector3(0, 1, 0);
  const lightCol = new THREE.Color(1, 1, 1);
  const skyCol = new THREE.Color(0.3, 0.38, 0.5);
  const gndCol = new THREE.Color(0.3, 0.25, 0.2);
  const envState = { dir: new THREE.Vector3(9, 9, 9), col: new THREE.Color(), sky: new THREE.Color() };
  const envOpts = { sky: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color(), sun: new THREE.Vector3(), sunColor: new THREE.Color() };

  /** Apply a quality preset: cloth budget, own shadow map, small-part shadow casting. */
  function applyQuality() {
    const name = ctx.quality?.preset ?? 'medium';
    lowQ = name === 'low';
    const b = CLOTH_BUDGET[name] ?? CLOTH_BUDGET.medium;
    clothRig.setBudget(b);
    setBodyTier(name, mats);
    placeCloakPins(b.cloakCols, b.pinRows ?? 1);
    collectShadowMeshes();
    castingSun = null;
    // One extra depth pass of the Caller alone: cheap enough for every preset.
    selfShadowOn = !!ctx.renderer;
    void name;
  }
  applyQuality();
  const offQuality = ctx.events.on('quality:change', applyQuality);

  // Off-screen or far away: skip the cloth and the own shadow (the cloth resyncs on return).
  const frustum = new THREE.Frustum();
  const projScreen = new THREE.Matrix4();
  const bounds = new THREE.Sphere(new THREE.Vector3(), 2.2);
  let clothSkipped = false;
  let clothDebt = 0;
  let clothTick = 0;
  let lodFar = false;
  /** Squared camera distance at the last update (own-pass level of detail, scale/perf). */
  let camDist2 = 0;


  function showSaddleProxy(on) {
    if (on && !saddleProxy) {
      const g = new THREE.BoxGeometry(1.9, 0.5, 3.4, 8, 1, 12);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        if (y > 0) p.setY(i, y - 0.18 * (x / 0.95) ** 2 + 0.015 * Math.sin(p.getZ(i) * 9));
      }
      g.translate(0, -0.25, 0.4);
      g.computeVertexNormals();
      saddleProxy = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x8a7660, roughness: 0.8, flatShading: true }));
      saddleProxy.name = 'caller-saddle-proxy';
      saddleProxy.receiveShadow = true;
      saddleProxy.castShadow = true;
      rig.add(saddleProxy);
    }
    if (saddleProxy) saddleProxy.visible = on;
    // The stand-in stands proud of the sand, so the rig is raised onto it.
    rig.position.y = on ? 0.55 : 0;
  }

  const api = {
    /** The Caller's root group (same object as `object3d`; origin at the feet, faces -Z). */
    group: root,
    object3d: root,
    sockets,
    /** Foot plants (world), counted, with a short log; read by the footprint system. */
    plants,
    /**
     * Animation preview for captures and tools: overrides speed, mode ('foot' | 'ride' |
     * 'mount'), horn, onGround, idle time and wear (goggles down, veil up); `saddle: true`
     * shows a stand-in saddle under the ride pose. Pass null to return to live state.
     * @param {null | { speed?: number, mode?: string, horn?: boolean, onGround?: boolean, idle?: number, wear?: boolean, saddle?: boolean }} opts
     */
    setPreview(opts) {
      preview = opts ? { ...opts } : null;
      showSaddleProxy(!!preview?.saddle);
      if (!preview) feetReset = true;
    },
    /**
     * Overlay pose (docs/specs/v2-motion.md 15): `fn(target, CH, dt, info)` runs after the
     * ride and mount layers and may write any channel. Setting `info.freeFoot` to -1 or 1
     * releases that foot and drives it by its channels (`fLx/fLy/fLz/toeL` or the right
     * ones, rig offsets from the root: x out, y above the ankle height, z forward -); when it
     * returns to 0 the foot locks where it comes down and reports a plant with
     * `plants.stomp = true`. Pass null to remove.
     * @param {null | ((target: Float32Array, CH: Record<string, number>, dt: number, info: { freeFoot: number, onFoot: boolean, speed: number, phase: number }) => void)} fn
     */
    setOverlay(fn) {
      overlay = typeof fn === 'function' ? fn : null;
    },
    /** Pose channel indices (for overlays). */
    channels: CH,
    /**
     * Hand targets (world points, or null): each given hand (wrist) is placed by a two-bone
     * arm solve, eased in over 0.25 s.
     * @param {null | {x: number, y: number, z: number}} left @param {null | {x: number, y: number, z: number}} right
     */
    setHandTargets(left, right) {
      handOn[-1] = !!left;
      handOn[1] = !!right;
      if (left) handT[-1].set(left.x, left.y, left.z);
      if (right) handT[1].set(right.x, right.y, right.z);
    },
    /** Gait state for tools and tests (read-only). */
    /** Crouch flag for a jump, written by player.js. */
    jump,
    gait: { feet: feetM, params: gaitP, unevenWalk, get exertion() { return exertion; }, get lean() { return leanSt.x; }, footRig },
    /** The player's target velocity (world xz, m/s); player.js fills it each frame on foot. */
    wish,
    /**
     * @param {number} dt seconds
     * @param {import('../main.js').Ctx['state'] | number} [state] the game state; anything else
     *   (such as the elapsed time `t` of the system update signature) means `ctx.state`
     */
    /** Milliseconds spent in the last update, by stage (filled only with the debug API). */
    stats: { pose: 0, light: 0, cloth: 0, shadow: 0, ownPass: 0, total: 0 },
    update(dt, state) {
      const st = resolveState(state, ctx.state);
      if (st.mode === 'paused' || st.mode === 'map') return;
      const timing = !!ctx.debug;
      const t0 = timing ? performance.now() : 0;
      clock += dt;
      updateRigFrame(dt, st);
      updateFrames();
      const info = computePose(dt, st);
      applyPose(dt, st, info);
      root.updateMatrixWorld(true);
      const t1 = timing ? performance.now() : 0;
      readLight();
      updateEnv();
      head?.update(dt);
      updateBodyUniforms(mats.shared, ctx.world, root.position.y);
      // Visibility: the cloth runs whenever the Caller is in view (every other frame past
      // 60 m, so a distant cloak still sways); the own shadow and the small parts only within
      // 25 m (beyond, the sun's shadow map takes him and hair, eyes, cords and lenses are a
      // pixel or less).
      bounds.center.copy(root.position).y += 1;
      const cam = ctx.camera;
      projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);
      const dist2 = cam.position.distanceToSquared(bounds.center);
      const inView = frustum.intersectsSphere(bounds) && dist2 < 400 * 400;
      const near = dist2 < 60 * 60;
      const far = dist2 > 25 * 25 && !preview;
      const seen = near && inView;
      camDist2 = dist2;
      if (far !== lodFar) {
        lodFar = far;
        for (const k of ['rope', 'lens', 'eye']) if (meshOf[k]) meshOf[k].visible = !far;
        riderLod.setFar(far);
      }
      riderLod.sync();
      const t1b = timing ? performance.now() : 0;
      if (seen || preview) {
        clothRig.update(dt + clothDebt, clothSkipped);
        slungGear.update(dt + clothDebt, clothRig.pieces[0], clothSkipped);
        clothSkipped = false;
        clothDebt = 0;
      } else if (inView && (clothTick++ & 1) === 0) {
        clothRig.update(dt + clothDebt, clothSkipped);
        slungGear.update(dt + clothDebt, clothRig.pieces[0], clothSkipped);
        clothSkipped = false;
        clothDebt = 0;
      } else if (inView) clothDebt = Math.min(0.05, clothDebt + dt);
      else clothSkipped = true;
      const t2 = timing ? performance.now() : 0;
      updateShadows(st, info, seen || !!preview, far, dt);
      if (timing) {
        const t3 = performance.now();
        api.stats.pose = t1 - t0;
        api.stats.cloth = t2 - t1b;
        api.stats.light = t1b - t1;
        api.stats.shadow = t3 - t2;
        api.stats.total = t3 - t0;
      }
    },
    dispose() {
      for (const off of offs) off();
      offQuality();
      clothRig.dispose();
      riderLod.dispose();
      head?.dispose();
      for (const mesh of meshes) mesh.geometry.dispose();
      ctx.scene?.remove(ground.mesh);
      ground.dispose();
      selfShadow.dispose();
      if (saddleProxy) {
        saddleProxy.geometry.dispose();
        saddleProxy.material.dispose();
      }
      for (const key of ['cloth', 'cloak', 'sash', 'sashTail', 'skin', 'eye', 'hair', 'brass', 'lens', 'leather', 'bone', 'rope']) mats[key].dispose();
      cloakShell.dispose(); // v2/cape hook (H2)
      for (const t of mats.textures) t.dispose();
      for (const m of depthMats.values()) m.dispose();
      mats.env.dispose();
      skeleton.dispose();
    },
  };

  api.clothStats = clothRig.stats;
  /** Reduced-mesh triangle counts (scale/perf). */
  api.lodStats = riderLod.stats;
  if (ctx.debug) ctx.debug.caller = { preview: (o) => api.setPreview(o), rider: api };
  return api;
}

// ---------------------------------------------------------------------------------------
// Level of detail (scale/perf). The Caller is about 113k triangles; the own shadow pass and
// the sun's cascades (riding, or beyond 25 m) drew all of them again. A clustered copy of the
// rigid parts, skinned to the same skeleton, stands in for them there and in the far view.

/**
 * Layer of the fine reduced parts, drawn only by the Caller's own shadow pass (shared with the
 * Waker's shadow proxy, wormMesh.js, which that pass never sees: it renders the Caller alone).
 */
export const RIDER_LOD_LAYER = 7;
/** Layer of the coarse reduced parts that cast into the sun's cascades (world/shadows.js). */
export const RIDER_CAST_LAYER = 6;

/**
 * Cluster size and inward shrink of the reduced mesh, metres. The shrink keeps the reduced
 * surface just inside the full one, so as a self-shadow caster it never shadows the surface
 * it stands for (the own shadow's receiver bias is about 8 mm).
 */
export const RIDER_LOD = { cell: 0.011, shrink: 0.004, near: 3.2, farCell: 0.03, farCellSkin: 0.018, farShrink: 0.008 };

/** Parts that get a reduced copy (hair cards, the eye, the lens and the yoke stay as they are). */
export const RIDER_LOD_KEYS = ['skin', 'cloth', 'cowl', 'hood', 'sash', 'leather', 'brass', 'bone', 'rope'];

/**
 * Vertex-clustering simplification of an indexed geometry (pure, tested). Vertices are
 * grouped by `cell`-sized boxes, by the dominant axis of their normal (so the two faces of a
 * thin shell never merge) and by the bone that weighs most on them (so parts that move apart
 * never merge); each group becomes one vertex at the group's mean position and mean normal,
 * with every other attribute (uv, colour, skin weights, baked AO) taken from the member
 * furthest out along that normal. Collapsed and repeated triangles are dropped.
 * @param {THREE.BufferGeometry} geo
 * @param {number} cell metres
 * @param {number} [shrink] metres moved against the normal
 * @returns {THREE.BufferGeometry}
 */
export function clusterGeometry(geo, cell, shrink = 0) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const n = pos.count;
  const map = new Int32Array(n);
  /** @type {Map<number, number>} */
  const groupOf = new Map();
  const sum = [];
  const inv = 1 / cell;
  const si = geo.attributes.skinIndex;
  const sw = geo.attributes.skinWeight;
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = nor ? nor.getX(i) : 0;
    const ny = nor ? nor.getY(i) : 1;
    const nz = nor ? nor.getZ(i) : 0;
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    const dir = ax >= ay && ax >= az ? (nx > 0 ? 0 : 1) : ay >= az ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
    // The bone that moves the vertex most: a sleeve never merges with the hip it rests on.
    let bone = 0;
    if (si && sw) {
      let w = -1;
      for (let k = 0; k < si.itemSize; k++) {
        const wk = sw.array[i * sw.itemSize + k];
        if (wk > w) {
          w = wk;
          bone = si.array[i * si.itemSize + k] & 255;
        }
      }
    }
    const key = (((Math.floor(x * inv) + 1024) * 2048 + (Math.floor(y * inv) + 1024)) * 2048 * 8 + (Math.floor(z * inv) + 1024) * 8 + dir) * 256 + bone;
    let g = groupOf.get(key);
    if (g === undefined) {
      g = sum.length / 7;
      groupOf.set(key, g);
      sum.push(0, 0, 0, 0, 0, 0, 0);
    }
    map[i] = g;
    const o = g * 7;
    sum[o] += x;
    sum[o + 1] += y;
    sum[o + 2] += z;
    sum[o + 3] += nx;
    sum[o + 4] += ny;
    sum[o + 5] += nz;
    sum[o + 6]++;
  }
  const groups = sum.length / 7;
  const rep = new Int32Array(groups).fill(-1);
  const best = new Float64Array(groups).fill(Infinity);
  for (let i = 0; i < n; i++) {
    const g = map[i];
    const o = g * 7;
    // The member furthest out along the group's mean normal: the one that is seen (a mouth
    // lining or an eye socket inside the same cell never lends its colour to the face).
    const d = -(pos.getX(i) * sum[o + 3] + pos.getY(i) * sum[o + 4] + pos.getZ(i) * sum[o + 5]);
    if (d < best[g]) {
      best[g] = d;
      rep[g] = i;
    }
  }
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const size = attr.itemSize;
    const src = attr.array;
    const dst = new /** @type {any} */ (src.constructor)(groups * size);
    for (let g = 0; g < groups; g++) for (let k = 0; k < size; k++) dst[g * size + k] = src[rep[g] * size + k];
    if (name === 'position' || name === 'normal') {
      const off = name === 'position' ? 0 : 3;
      for (let g = 0; g < groups; g++) {
        const o = g * 7;
        const c = sum[o + 6];
        let a = sum[o + off] / c;
        let b = sum[o + off + 1] / c;
        let e = sum[o + off + 2] / c;
        if (off === 3) {
          const l = Math.hypot(a, b, e) || 1;
          a /= l;
          b /= l;
          e /= l;
        }
        dst[g * 3] = a;
        dst[g * 3 + 1] = b;
        dst[g * 3 + 2] = e;
      }
    }
    out.setAttribute(name, new THREE.BufferAttribute(dst, size, attr.normalized));
  }
  if (shrink && nor) {
    const p = out.attributes.position.array;
    const q = out.attributes.normal.array;
    for (let i = 0; i < p.length; i++) p[i] -= q[i] * shrink;
  }
  const src = geo.index ? geo.index.array : Array.from({ length: n }, (_, i) => i);
  const idx = [];
  const seen = new Set();
  for (let t = 0; t < src.length; t += 3) {
    const a = map[src[t]];
    const b = map[src[t + 1]];
    const c = map[src[t + 2]];
    if (a === b || b === c || a === c) continue;
    const lo = Math.min(a, b, c);
    const hi = Math.max(a, b, c);
    const k = (lo * groups + (a + b + c - lo - hi)) * groups + hi;
    if (seen.has(k)) continue;
    seen.add(k);
    idx.push(a, b, c);
  }
  out.setIndex(groups > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return out;
}

/**
 * Build the reduced copies of the rigid parts (same materials, same skeleton), two per part:
 * - fine (`lod`, cell 1.1 cm, on RIDER_LOD_LAYER): the own shadow pass at game-camera range;
 * - coarse (`far`, cell 3 cm, 1.8 cm for the skin so hands keep their fingers, on
 *   RIDER_CAST_LAYER): the sun's cascades, and the view itself beyond 25 m (`setFar(true)` puts it on layer 0 and takes the full part off it).
 * @param {Record<string, THREE.SkinnedMesh>} meshOf
 * @param {THREE.Object3D} parent
 * @param {THREE.Skeleton} skeleton
 */
function createRiderLod(meshOf, parent, skeleton) {
  /** @type {Array<{ key: string, full: THREE.SkinnedMesh, lod: THREE.SkinnedMesh, far: THREE.SkinnedMesh }>} */
  const pairs = [];
  const stats = { fullTris: 0, tris: 0, farTris: 0 };
  const make = (full, g, name, mask) => {
    const m = new THREE.SkinnedMesh(g, full.material);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.layers.mask = mask;
    m.bind(skeleton, full.bindMatrix);
    parent.add(m);
    return m;
  };
  for (const key of RIDER_LOD_KEYS) {
    const full = meshOf[key];
    if (!full) continue;
    const lod = make(full, clusterGeometry(full.geometry, RIDER_LOD.cell, RIDER_LOD.shrink), `caller-lod-${key}`, 1 << RIDER_LOD_LAYER);
    const far = make(full, clusterGeometry(full.geometry, key === 'skin' ? RIDER_LOD.farCellSkin : RIDER_LOD.farCell, RIDER_LOD.farShrink), `caller-far-${key}`, 1 << RIDER_CAST_LAYER);
    pairs.push({ key, full, lod, far });
    stats.fullTris += full.geometry.index.count / 3;
    stats.tris += lod.geometry.index.count / 3;
    stats.farTris += far.geometry.index.count / 3;
  }
  let isFar = false;
  return {
    pairs,
    stats,
    get far() {
      return isFar;
    },
    /** Far view: the coarse parts are drawn instead of the full ones. */
    setFar(on) {
      isFar = on;
      for (const p of pairs) {
        p.full.layers.mask = on ? 0 : 1;
        p.far.layers.mask = on ? 1 | (1 << RIDER_CAST_LAYER) : 1 << RIDER_CAST_LAYER;
      }
    },
    /** The reduced parts follow the wear state (hood, cowl) of the parts they stand for. */
    sync() {
      for (const p of pairs) p.lod.visible = p.far.visible = p.full.visible;
    },
    dispose() {
      for (const p of pairs) {
        for (const m of [p.lod, p.far]) {
          parent.remove(m);
          m.geometry.dispose();
        }
      }
    },
  };
}
