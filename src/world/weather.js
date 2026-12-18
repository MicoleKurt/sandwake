/**
 * Wind model, sandstorm scheduling and the storm's own visuals.
 *
 * - `ctx.world.wind.dir` (unit Vector2 in the xz plane, the way the wind blows) wanders a few
 *   degrees around the prevailing wind; `ctx.world.wind.strength` (0..1) breathes and gusts,
 *   rises continuously before and during a storm, and is critically damped (about 2 s) so it
 *   never steps.
 * - `ctx.world.storm` (0..1) is the storm envelope from the pure scheduler
 *   (`createStormSchedule`): sky, fog, post grade, sand and audio already read it, so the
 *   visibility drop and the warm monochrome grade follow from this one value.
 * - `ctx.world.stormWarning` (0..1) rises during the 20 s before a storm; the wind rises with it
 *   and (High and Ultra) a sunlit, billowing storm wall of lobed dust rolls in from upwind.
 * - `ctx.world.stormFog = { density, color }` (spec 7.2): this frame's fog after the storm terms
 *   (warning haze +15%, the dust ahead of the arriving front, gusts that breathe visibility
 *   between about 80 and 200 m). `lateUpdate()` applies it to the shared height fog after the
 *   sky has set its own values; the ambient system calls it.
 * - `ctx.world.windPush` (Vector2, m/s) is the storm's push on a walking player. It is applied
 *   here to `state.player.position` in mode `foot` (displacement, never velocity), with shelter
 *   in the lee of rock.
 * - Inside the storm: short motion-blurred grains of sand skimming the lowest metres around the
 *   camera, and rows of rolling, self-shadowed dust billows from 8 to 150 m that give the air
 *   depth and parallax (the ambient system adds ground drift).
 *
 * Events: `storm:start` when the ramp begins, `storm:end` when the value returns to 0.
 * `debug:storm` (or `debug.storm()`) starts one at once.
 * @module world/weather
 */
import * as THREE from 'three';
import { createNoise } from '../core/noise.js';
import { mulberry32 } from '../core/rng.js';
import { PREVAILING_WIND } from './heightfield.js';
import { fogUniforms } from './sky.js';
import { makeDustMaterial, refreshDustLighting, advanceDustFlow, qualityName, STREAK_BOX, AIR_PERIOD } from '../fx/ambient.js';

const BASE_ANGLE = Math.atan2(PREVAILING_WIND.z, PREVAILING_WIND.x);

/** Storm timing (seconds). */
export const STORM_TIMING = Object.freeze({
  FIRST_MIN: 480,
  FIRST_SPAN: 120,
  GAP_MIN: 360,
  GAP_SPAN: 240,
  DURATION_MIN: 60,
  DURATION_SPAN: 30,
  RAMP_IN: 12,
  RAMP_OUT: 15,
  WARNING: 20,
  AFTER_COMPLETE: 180,
});

/** Storm wall speed (m/s) and when it reaches the player, in seconds after the ramp begins. */
const WALL_SPEED = 75;
const WALL_ARRIVAL = 7;

/** Modes in which the storm clock runs. */
const PLAYING = new Set(['foot', 'mounting', 'riding']);

/** Per-quality storm budgets (wp2 spec section 12: the wall is High and Ultra only). */
const BUDGET = {
  low: { streaks: 1500, puffs: 16, slices: 3, wall: false },
  medium: { streaks: 4000, puffs: 40, slices: 4, wall: false },
  high: { streaks: 8000, puffs: 40, slices: 6, wall: true },
  ultra: { streaks: 12000, puffs: 60, slices: 6, wall: true },
};
const MAX_STREAKS = 12000;
const MAX_PUFFS = 60;
/** Storm-air slice distances (m), nearest first; a preset draws the first N. */
const SLICE_DIST = [9, 16, 26, 40, 60, 90];

/**
 * Quintic smootherstep on 0..1.
 * @param {number} x
 * @returns {number}
 */
export function smootherstep(x) {
  const t = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Storm envelope for a storm of `duration` seconds at `t` seconds after its ramp began:
 * 12 s smootherstep in, hold, 15 s smootherstep out.
 * @param {number} t
 * @param {number} duration
 * @returns {number} 0..1
 */
export function stormEnvelope(t, duration) {
  if (t <= 0 || t >= duration) return 0;
  const up = smootherstep(t / STORM_TIMING.RAMP_IN);
  const down = smootherstep((duration - t) / STORM_TIMING.RAMP_OUT);
  return Math.min(up, down);
}

/**
 * @typedef {Object} StormSchedule
 * @property {(dt: number, playing: boolean) => ('start'|'end'|null)} update
 *   advance the clock; returns the event to emit this step, if any
 * @property {number} storm      envelope 0..1
 * @property {number} warning    0..1 during the warning before a ramp, 1 while the storm lasts
 * @property {number} windBoost  0..1, continuous: how far the storm lifts the wind toward full
 *   strength (eases in with the warning, holds, eases out with the ramp-out)
 * @property {'calm'|'warning'|'storm'} phase
 * @property {number} countdown  seconds until the next ramp begins (calm and warning)
 * @property {number} stormTime  seconds since the current ramp began (storm)
 * @property {number} duration   duration of the current or next storm, seconds
 * @property {(duration?: number, warning?: number) => void} trigger
 *   start a storm after `warning` seconds (0 = now); ignored while one is running
 * @property {(seconds: number) => void} hold  no storm may start for `seconds` (a warning
 *   already in progress is left to run)
 * @property {() => boolean} calm  end any storm or warning at once and restart the gap;
 *   returns true if a storm was running (the caller emits `storm:end`)
 */

/**
 * Pure storm scheduler. First storm no earlier than 480 s of play, then one every 360-600 s
 * after the previous ends, each lasting 60-90 s. The clock only runs while `playing`.
 * @param {() => number} rng uniform [0, 1)
 * @returns {StormSchedule}
 */
export function createStormSchedule(rng) {
  const T = STORM_TIMING;
  let warnLen = T.WARNING;
  let holdLeft = 0;
  let boostAtStart = 0;

  function stormBoost() {
    const up = Math.max(boostAtStart, smootherstep(s.stormTime / T.RAMP_IN));
    const down = smootherstep((s.duration - s.stormTime) / T.RAMP_OUT);
    return Math.min(up, down);
  }

  /** @type {StormSchedule} */
  const s = {
    storm: 0,
    warning: 0,
    windBoost: 0,
    phase: 'calm',
    countdown: T.FIRST_MIN + T.FIRST_SPAN * rng(),
    stormTime: 0,
    duration: T.DURATION_MIN + T.DURATION_SPAN * rng(),
    update(dt, playing) {
      if (!playing || dt <= 0) return null;
      if (s.phase === 'storm') {
        s.stormTime += dt;
        if (s.stormTime >= s.duration) {
          s.phase = 'calm';
          s.storm = 0;
          s.warning = 0;
          s.windBoost = 0;
          s.stormTime = 0;
          s.countdown = T.GAP_MIN + T.GAP_SPAN * rng();
          s.duration = T.DURATION_MIN + T.DURATION_SPAN * rng();
          warnLen = T.WARNING;
          return 'end';
        }
        s.storm = stormEnvelope(s.stormTime, s.duration);
        s.warning = 1;
        s.windBoost = stormBoost();
        return null;
      }
      if (holdLeft > 0) {
        holdLeft = Math.max(0, holdLeft - dt);
        // A warning already under way runs on: pulling it back would snap the wind and the wall.
        if (s.phase === 'calm') s.countdown = Math.max(s.countdown, holdLeft + warnLen);
      }
      s.countdown -= dt;
      if (s.countdown <= 0) {
        boostAtStart = s.windBoost;
        s.phase = 'storm';
        s.stormTime = Math.min(-s.countdown, dt);
        s.countdown = 0;
        s.storm = stormEnvelope(s.stormTime, s.duration);
        s.warning = 1;
        s.windBoost = stormBoost();
        return 'start';
      }
      if (s.countdown <= warnLen) {
        s.phase = 'warning';
        s.warning = 1 - s.countdown / warnLen;
      } else {
        s.phase = 'calm';
        s.warning = 0;
      }
      s.windBoost = smootherstep(s.warning);
      return null;
    },
    trigger(duration = 75, warning = 0) {
      if (s.phase === 'storm') return;
      holdLeft = 0;
      s.duration = Math.max(T.RAMP_IN + T.RAMP_OUT, duration);
      warnLen = warning > 0 ? warning : T.WARNING;
      s.countdown = warning > 0 ? warning : 1e-6;
    },
    hold(seconds) {
      holdLeft = Math.max(holdLeft, seconds);
    },
    calm() {
      const was = s.phase === 'storm';
      s.phase = 'calm';
      s.storm = 0;
      s.warning = 0;
      s.windBoost = 0;
      s.stormTime = 0;
      s.countdown = T.GAP_MIN + T.GAP_SPAN * rng();
      warnLen = T.WARNING;
      return was;
    },
  };
  return s;
}

/**
 * Critically damped follow of `state.x` toward `target` (no overshoot; settles in about
 * `4 / omega` seconds). Pure; used to keep the wind strength from ever stepping.
 * @param {{x: number, v: number}} state mutated
 * @param {number} target
 * @param {number} dt
 * @param {number} [omega=2.2]
 * @returns {number} the new value
 */
export function dampToward(state, target, dt, omega = 2.2) {
  const a = omega * omega * (target - state.x) - 2 * omega * state.v;
  state.v += a * dt;
  state.x += state.v * dt;
  return state.x;
}

/**
 * Distance (m) of the storm wall upwind of the player, or a negative number once it has passed.
 * @param {StormSchedule} s
 * @returns {number}
 */
export function wallDistance(s) {
  if (s.phase === 'storm') return WALL_SPEED * (WALL_ARRIVAL - s.stormTime);
  if (s.phase === 'warning') return WALL_SPEED * (s.countdown + WALL_ARRIVAL);
  return Infinity;
}

/**
 * Storm push on a walking player (m/s along the wind): `1.6 * storm * gust * shelter`.
 * @param {number} storm 0..1
 * @param {number} gust  around 1
 * @param {boolean} sheltered rock at least 1.5 m higher lies 6 m upwind
 * @returns {number}
 */
export function pushSpeed(storm, gust, sheltered) {
  return 1.6 * storm * gust * (sheltered ? 0.2 : 1);
}

/**
 * Storm fog density multiplier for the shared height fog (spec 7.1/7.2): +15% haze through the
 * warning, the dust carried ahead of an arriving wall, and gusts that breathe visibility.
 * @param {{storm: number, warning: number, wallDist: number, gust: number}} s gust in -1..1
 * @returns {{mul: number, add: number}} density' = (density * mul + add)
 */
export function stormFogTerms({ storm, warning, wallDist, gust }) {
  const warn = 1 + 0.15 * warning * (1 - storm);
  const front = Number.isFinite(wallDist) ? smootherstep((350 - wallDist) / 450) * (1 - storm) : 0;
  const pulse = 1 + storm * 0.42 * gust;
  return { mul: warn * pulse, add: 0.02 * front * pulse };
}

// ---------------------------------------------------------------------------------------
// Storm streaks: short motion-blurred grains skimming the lowest metres around the camera.

const STREAK_VERT = /* glsl */ `
attribute vec4 aSeed;   // xz in the box (0..1), speed class (0..1), tint
attribute vec3 aShape;  // length m (at speed class 1), width m, height above ground m
uniform vec3 uGround;   // ground height under the camera, slope x, slope z
uniform float uPxScale;
uniform float uAlpha;
varying float vAlpha;
varying float vTint;
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
	// Speed classes in quarters so the flow offset (wrapped at 4 boxes) never jumps.
	float k = 0.75 + 0.25 * floor( aSeed.z * 2.999 );
	float box = ${STREAK_BOX.toFixed(1)};
	vec2 rel = mod( aSeed.xy * box + uFlowStreak * k - cameraPosition.xz, box ) - 0.5 * box;
	float g = uGround.x + dot( rel, uGround.yz );
	float y = g + aShape.z + 0.08 * sin( uTime * ( 1.3 + aSeed.z ) + aSeed.x * 40.0 );
	vec3 head = vec3( cameraPosition.x + rel.x, y, cameraPosition.z + rel.y );
	vec3 dir = normalize( vec3( uWind.x, -0.04, uWind.y ) );
	// Length is speed x shutter: faster grains streak a little longer.
	vec3 tail = head - dir * aShape.x * k;
	vec4 mvHead = viewMatrix * vec4( head, 1.0 );
	vec4 mvTail = viewMatrix * vec4( tail, 1.0 );
	vec3 along = mvHead.xyz - mvTail.xyz;
	vec4 mvPosition = mix( mvTail, mvHead, position.x );
	vec3 side = normalize( cross( along, mvPosition.xyz ) + 1e-5 );
	float dist = max( -mvPosition.z, 0.01 );
	float w = max( aShape.y, 1.0 * uPxScale * dist );
	mvPosition.xyz += side * position.y * w;
	gl_Position = projectionMatrix * mvPosition;
	vec2 edge = abs( rel ) / ( 0.5 * box );
	float boxFade = 1.0 - smoothstep( 0.6, 1.0, max( edge.x, edge.y ) );
	vec3 vd = head - cameraPosition;
	float vl = length( vd );
	vd /= max( vl, 1e-3 );
	float camFade = smoothstep( 2.0, 5.0, vl );
	// Looking along the wind (up- or downwind) they would burst from a vanishing point: keep
	// only the grains crossing the view.
	vec2 vh = normalize( vd.xz + 1e-5 );
	float across = abs( vh.x * dir.z - vh.y * dir.x ) / max( length( dir.xz ), 1e-3 );
	float alongFade = smoothstep( 0.45, 0.8, across );
	// Above the eye they are seen against the sky and read as rain: keep them low.
	float skyFade = 1.0 - smoothstep( -0.04, 0.1, vd.y );
	// Most grains are faint; a few catch the eye.
	vAlpha = uAlpha * boxFade * camFade * alongFade * skyFade * ( aShape.y / w ) * ( 0.25 + 0.75 * aSeed.w * aSeed.w );
	vTint = aSeed.w;
	vUv = position.xy;
	DUST_RAY
	#include <fog_vertex>
}
`;

const STREAK_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
varying float vAlpha;
varying float vTint;
varying vec2 vUv;
#include <fog_pars_fragment>
void main() {
	float across = 1.0 - vUv.y * vUv.y;
	float along = sin( 3.14159 * vUv.x );
	float a = vAlpha * across * along;
	if ( a < 0.002 ) discard;
	vec3 rd = normalize( vDustRay );
	// Lit like the sand they came from (a little lighter or darker per grain); the fog then
	// takes them into the air with distance, so they never glow against the ground.
	vec3 col = dustShade( uAlbedo * mix( 0.8, 1.15, vTint ), vec3( 0.0, 1.0, 0.0 ), rd, 0.3, 1.0 );
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// Storm air: a few camera-facing slices through wind-advected 3D dust density. Sampling the
// noise at each slice's world position gives the air real structure and parallax; each slice
// fades where the ground (a plane fitted under the camera) comes close to it, so no slice ever
// draws a contour line across the terrain.

const AIR_VERT = /* glsl */ `
attribute float aDist;
uniform vec2 uTanHalf;
varying vec3 vWorld;
varying float vDist;
#include <fog_pars_vertex>
void main() {
	float D = aDist;
	vec4 mvPosition = vec4( position.xy * uTanHalf * D * 1.02, -D, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vWorld = ( mvPosition.xyz - viewMatrix[ 3 ].xyz ) * mat3( viewMatrix );
	vDist = D;
	DUST_RAY
	#include <fog_vertex>
}
`;

const AIR_FRAG = /* glsl */ `
uniform vec3 uGround;
uniform float uAlpha;
varying vec3 vWorld;
varying float vDist;
#include <fog_pars_fragment>
void main() {
	vec3 p = vWorld;
	float k = 8.0 / ${AIR_PERIOD.toFixed(1)};
	float hy = p.y - uGround.x;
	vec3 q = vec3( ( p.x - uFlowAir.x ) * k, hy * 0.07 + uTime * 0.05, ( p.z - uFlowAir.y ) * k );
	float n = dfbm2( q * 1.6 ) * 0.7 + dnoise( q * 5.0 + vec3( 0.0, uTime * 0.11, 0.0 ) ) * 0.3;
	float dens = smoothstep( 0.38, 0.72, n );
	vec3 rd = normalize( vDustRay );
	// Distance along the view ray to the ground plane under the camera.
	float denom = rd.y - uGround.y * rd.x - uGround.z * rd.z;
	float h0 = cameraPosition.y - uGround.x;
	float tg = denom < -1e-4 ? h0 / -denom : 1e5;
	float gfade = smoothstep( vDist, vDist * 1.6 + 3.0, tg );
	// Dust is thickest low down.
	float low = 0.55 + 0.45 * exp( -max( hy, 0.0 ) / 30.0 );
	float a = uAlpha * dens * gfade * low;
	if ( a < 0.003 ) discard;
	vec3 col = vec3( 1.0 );
	#ifdef USE_FOG
		// Dense pockets swallow light: darker and a little redder than the air around them.
		col = fogColor * mix( vec3( 1.06 ), vec3( 0.62, 0.56, 0.5 ), dens );
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// Dust billows: rows of rolling, self-shadowed volumes that give the storm air depth.

const PUFF_VERT = /* glsl */ `
attribute vec4 aPos;    // centre xyz, ground height under it
attribute vec4 aShape;  // diameter m, seed, alpha, unused
uniform float uAlpha;
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vAboveGround;
varying vec2 vSunScr;
varying float vRot;
#include <fog_pars_vertex>
void main() {
	float size = aShape.x;
	float ang = aShape.y * 6.283 + uTime * ( fract( aShape.y * 7.0 ) - 0.5 ) * 0.2;
	vec2 c = vec2( cos( ang ), sin( ang ) );
	vec2 q = mat2( c.x, c.y, -c.y, c.x ) * position.xy * size;
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vec3 wp = aPos.xyz + right * q.x + up * q.y;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy * 2.0;
	vSeed = aShape.y * 37.0;
	vAboveGround = ( wp.y - aPos.w ) / size;
	vAlpha = uAlpha * aShape.z;
	vec3 sv = ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz;
	vSunScr = mat2( c.x, -c.y, c.y, c.x ) * normalize( sv.xy + 1e-4 ) * clamp( length( sv.xy ), 0.25, 1.0 );
	vRot = ang;
	DUST_RAY
	#include <fog_vertex>
}
`;

const PUFF_FRAG = /* glsl */ `
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vAboveGround;
varying vec2 vSunScr;
varying float vRot;
#include <fog_pars_fragment>
float puffDensity( vec2 p, bool fine ) {
	float r2 = dot( p, p );
	vec3 q = vec3( p * 1.5 + vSeed, uTime * 0.12 + vSeed );
	float n = fine ? dfbm( q ) : dfbm2( q );
	return clamp( ( 1.0 - r2 ) * 1.25 + ( n - 0.55 ) * 2.6, 0.0, 1.0 );
}
void main() {
	// No depth texture: thin out where the billboard dips toward the ground under it.
	float d = puffDensity( vUv, true ) * smoothstep( -0.1, 0.35, vAboveGround );
	if ( d * vAlpha < 0.003 ) discard;
	float tap = puffDensity( vUv + vSunScr * 0.4, false );
	float sunVis = exp( -2.0 * tap );
	// View-space sphere normal, turned back into the billboard's frame, then into world space.
	float r2 = min( dot( vUv, vUv ), 1.0 );
	vec2 cr = vec2( cos( vRot ), sin( vRot ) );
	vec2 sv = mat2( cr.x, cr.y, -cr.y, cr.x ) * vUv;
	vec3 n = normalize( vec3( sv, sqrt( 1.0 - r2 ) ) * mat3( viewMatrix ) );
	float wrapL = clamp( dot( n, uSunDir ) * 0.5 + 0.5, 0.0, 1.0 );
	// Contrast against the storm air: dark, self-shadowed cores and undersides, lit crowns.
	float lit = clamp( wrapL * sunVis + 0.3 * n.y - 0.45 * d + 0.15, 0.0, 1.0 );
	vec3 col = vec3( 1.0 );
	#ifdef USE_FOG
		col = fogColor * mix( 0.6, 1.2, lit );
	#endif
	gl_FragColor = vec4( col, d * vAlpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/** Billow rows: toroidal box (m), fade-in distance (m), diameter range (m), share of the budget. */
const PUFF_ROWS = [
  { box: 60, near: 8, size: [5, 9], share: 0.3 },
  { box: 120, near: 22, size: [11, 20], share: 0.28 },
  { box: 220, near: 48, size: [22, 36], share: 0.24 },
  { box: 320, near: 90, size: [38, 58], share: 0.18 },
];

// ---------------------------------------------------------------------------------------
// Storm wall: a kilometres-wide front of sunlit dust lobes rolling in from upwind.

const WALL_VERT = /* glsl */ `
attribute vec4 aLobe;   // centre xyz, diameter m
attribute vec4 aLobeI;  // seed, shade, alpha, height fraction
varying vec2 vUv;
varying float vSeed;
varying float vShade;
varying float vAlpha;
varying float vHgt;
#include <fog_pars_vertex>
void main() {
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vec3 wp = aLobe.xyz + ( right * position.x + up * position.y ) * aLobe.w;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy * 2.0;
	vSeed = aLobeI.x;
	vShade = aLobeI.y;
	vAlpha = aLobeI.z;
	vHgt = aLobeI.w;
	DUST_RAY
	#include <fog_vertex>
}
`;

const WALL_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
uniform float uNear;
uniform vec3 uWDir;
varying vec2 vUv;
varying float vSeed;
varying float vShade;
varying float vAlpha;
varying float vHgt;
#include <fog_pars_fragment>
void main() {
	vec2 q = vUv;
	float r2 = dot( q, q );
	if ( r2 > 1.0 ) discard;
	// Cauliflower lobe: a sphere whose rim is eroded into crisp sub-lobes, boiling slowly.
	vec3 nq = vec3( q * 1.6 + vSeed, uTime * 0.025 + vSeed );
	float e = dfbm( nq );
	float bump = dnoise( vec3( q * 4.5 + vSeed * 1.3, uTime * 0.04 + vSeed ) );
	float body = ( 1.0 - r2 ) * 0.9 + ( e - 0.5 ) * 1.45 + ( bump - 0.5 ) * 0.35;
	// Crisp where the crown meets the sky, soft where lobes merge into the body; the sprite's
	// own circle always fades out well inside the quad, so no disc rim ever shows.
	float d = smoothstep( 0.02, mix( 0.9, 0.3, vHgt * vHgt ), body ) * ( 1.0 - smoothstep( 0.25, 0.9, r2 ) );
	float a = d * vAlpha;
	if ( a < 0.003 ) discard;
	// Relief: the sphere normal bent by the sub-lobes, then into world space.
	vec2 bend = vec2( dnoise( nq * 2.0 + 3.1 ), dnoise( nq * 2.0 + 7.7 ) ) - 0.5;
	vec3 nv = normalize( vec3( q + bend * 0.8, sqrt( 1.0 - r2 ) + 0.35 ) );
	vec3 n = normalize( nv * mat3( viewMatrix ) );
	// Blend toward the normal of the whole front (facing downwind, rounding over at the top) so
	// the lobes read as relief on one mass rather than separate balls.
	vec3 massN = normalize( uWDir * ( 1.0 - 0.6 * vHgt ) + vec3( 0.0, 0.25 + 0.9 * vHgt, 0.0 ) );
	n = normalize( mix( n, massN, mix( 0.85, 0.4, vHgt * vHgt ) ) );
	vec3 rd = normalize( vDustRay );
	float ndl = dot( n, uSunDir );
	float wrapL = clamp( ndl * 0.65 + 0.35, 0.0, 1.0 );
	// Self-shadow: deep folds between sub-lobes, and lobes low in the front sit in the shade of
	// the crown above them.
	float fold = mix( 0.6, 1.0, smoothstep( 0.25, 0.75, e ) );
	float sunVis = vShade * fold;
	vec3 alb = uAlbedo * mix( 0.78, 1.1, vHgt );
	vec3 amb = mix( uGroundAmb, uSkyAmb, clamp( n.y * 0.5 + 0.5, 0.0, 1.0 ) ) * mix( 0.45, 1.0, vShade ) * fold;
	vec3 col = alb * ( amb + uSunCol * sunVis * wrapL ) * 0.3183;
	// Multiple scattering keeps even the shaded face warm; thin rims glow when backlit.
	col += alb * alb * uSunCol * 0.05 * vShade;
	col += alb * uSunCol * 0.3183 * 0.25 * dPhase( dot( rd, uSunDir ), 0.6 ) * ( 1.0 - d ) * vShade;
	#ifdef USE_FOG
		// Arriving, the wall becomes the storm air.
		col = mix( col, fogColor, 0.75 * uNear );
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// The front's body: a continuous curtain behind the foot row, from below the dunes up to the
// body lobes, so the lobes read as relief on one mass and the base never floats. Drawn before
// the lobes, which all blend over it.
const BODY_VERT = /* glsl */ `
uniform vec3 uCenter;   // front centre on the ground (world)
uniform vec2 uDir;      // direction the front travels (downwind), xz
uniform float uWG[ 14 ]; // ground height along the front, every 200 m from -1300 m
varying vec2 vWall;     // along-front m, height above local ground m
varying float vEdge;
#include <fog_pars_vertex>
void main() {
	vec2 side = vec2( -uDir.y, uDir.x );
	float u = position.x;
	float back = 0.00011 * u * u + 70.0;
	vec2 xz = uCenter.xz + side * u - uDir * back;
	float gi = clamp( ( u + 1300.0 ) / 200.0, 0.0, 12.999 );
	int g0 = int( floor( gi ) );
	float g = mix( uWG[ g0 ], uWG[ g0 + 1 ], gi - float( g0 ) );
	float h = -80.0 + position.y * 380.0;
	vec4 mvPosition = viewMatrix * vec4( xz.x, g + h, xz.y, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vWall = vec2( u, h );
	vEdge = abs( u ) / 1300.0;
	DUST_RAY
	#include <fog_vertex>
}
`;

const BODY_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
uniform float uAlpha;
uniform float uNear;
uniform float uSeed;
uniform vec3 uWDir;
varying vec2 vWall;
varying float vEdge;
#include <fog_pars_fragment>
void main() {
	vec3 p = vec3( vWall.x / 170.0 + uSeed, vWall.y / 170.0 - uTime * 0.03, uTime * 0.015 );
	float n = dfbm( p );
	float top = 190.0 + 70.0 * dfbm2( vec3( vWall.x / 600.0 + uSeed, 1.0, uTime * 0.01 ) );
	float edge = top + ( n - 0.5 ) * 160.0;
	float dens = 1.0 - smoothstep( edge - 40.0, edge + 10.0, vWall.y );
	// Opaque floor up to ~60 % of the front's height: the eroded top may be ragged, but the
	// sky never shows through the lower wall.
	float floorH = 0.6 * top;
	dens = max( dens, 1.0 - smoothstep( floorH - 30.0, floorH + 15.0, vWall.y ) );
	dens *= 1.0 - smoothstep( 0.8, 1.0, vEdge );
	float a = dens * uAlpha;
	if ( a < 0.004 ) discard;
	float hgt = clamp( vWall.y / 260.0, 0.0, 1.0 );
	// Billowing relief from the density gradient, on the face of a front that leans downwind.
	float dx = dfbm2( p + vec3( 0.06, 0.0, 0.0 ) ) - dfbm2( p );
	float dy = dfbm2( p + vec3( 0.0, 0.06, 0.0 ) ) - dfbm2( p );
	vec3 side = vec3( -uWDir.z, 0.0, uWDir.x );
	vec3 nrm = normalize( uWDir * 0.9 + vec3( 0.0, 0.35 + 0.4 * hgt, 0.0 ) - side * dx * 9.0 - vec3( 0.0, dy * 9.0, 0.0 ) );
	float fold = mix( 0.5, 1.0, smoothstep( 0.3, 0.7, n ) );
	float shade = mix( 0.45, 0.75, hgt ) * fold;
	vec3 alb = uAlbedo * mix( 0.72, 0.95, hgt );
	vec3 amb = mix( uGroundAmb, uSkyAmb, clamp( nrm.y * 0.5 + 0.5, 0.0, 1.0 ) ) * shade;
	vec3 col = alb * ( amb + uSunCol * shade * clamp( dot( nrm, uSunDir ) * 0.65 + 0.35, 0.0, 1.0 ) ) * 0.3183;
	col += alb * alb * uSunCol * 0.05 * shade;
	#ifdef USE_FOG
		col = mix( col, fogColor, 0.75 * uNear );
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/**
 * Lay out the wall's lobes in front-local coordinates: `u` along the front (m), `d` upwind of
 * the front line (m), `y` above the ground (m), diameter, shade and height fraction. Rows: a
 * rolling foot of smaller puffs, two body rows, and a crown whose height wanders along the front.
 * @param {() => number} rand
 * @returns {{u: number, d: number, y: number, size: number, seed: number, shade: number, hgt: number}[]}
 */
export function buildWallLobes(rand) {
  const HALF = 1300;
  const lobes = [];
  const crown = (u) => 390 + 95 * Math.sin(u * 0.0029 + 1.3) + 60 * Math.sin(u * 0.0081 + 0.4) + 35 * Math.sin(u * 0.019 + 2.2);
  const row = (count, fn) => {
    for (let i = 0; i < count; i++) {
      const u = -HALF + ((i + 0.15 + 0.7 * rand()) / count) * 2 * HALF;
      lobes.push({ u, seed: rand() * 40, ...fn(u) });
    }
  };
  // Ground skirt: wide, low, half-buried billows on the front line, so the base of the wall
  // hugs the dunes instead of ending in a flat line at the horizon.
  row(30, () => {
    const size = 120 + 70 * rand();
    return { size, y: -size * 0.18, d: 8 * rand(), shade: 0.42, hgt: 0.0 };
  });
  // Rolling foot: dense puffs half buried in the dunes.
  row(52, () => {
    const size = 60 + 55 * rand();
    return { size, y: size * 0.08, d: 5 + 35 * rand(), shade: 0.5, hgt: 0.0 };
  });
  row(42, () => {
    const size = 130 + 90 * rand();
    return { size, y: 60 + 100 * rand(), d: 30 + 90 * rand(), shade: 0.62, hgt: 0.25 };
  });
  row(38, (u) => {
    const size = 150 + 90 * rand();
    return { size, y: Math.min(crown(u) - 120, 170 + 110 * rand()), d: 100 + 120 * rand(), shade: 0.8, hgt: 0.55 };
  });
  row(40, (u) => {
    const size = 120 + 120 * rand();
    return { size, y: crown(u) - size * 0.3 + 20 * rand(), d: 160 + 180 * rand(), shade: 1.0, hgt: 0.9 };
  });
  // Small sub-lobes along the crown: the crisp, sunlit cauliflower edge.
  row(34, (u) => {
    const size = 45 + 50 * rand();
    // Sunk into the crown so they read as relief on the mass, not puffs floating above it.
    return { size, y: crown(u) - size * 0.3 + 15 * rand(), d: 190 + 150 * rand(), shade: 1.0, hgt: 1.0 };
  });
  return lobes;
}

/**
 * Weather system: wind, storm scheduling, storm push and storm visuals.
 * @param {import('../main.js').Ctx} ctx
 */
export function createWeatherSystem(ctx) {
  const { scene, events, world, camera } = ctx;
  const noise = createNoise(0x3a1d);
  const wind = world.wind;
  const schedule = createStormSchedule(mulberry32((world.seed ^ 0x51f0a7) >>> 0));
  world.storm = 0;
  world.stormWarning = 0;
  world.windPush = new THREE.Vector2();
  world.stormFog = { density: 0, color: new THREE.Color() };

  const budget = () => BUDGET[qualityName(ctx)] || BUDGET.medium;

  // --- streaks -------------------------------------------------------------------------
  const rand = mulberry32(0x5eed51);
  const streakGeo = new THREE.InstancedBufferGeometry();
  streakGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  streakGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const sSeed = new Float32Array(MAX_STREAKS * 4);
  const sShape = new Float32Array(MAX_STREAKS * 3);
  for (let i = 0; i < MAX_STREAKS; i++) {
    sSeed[i * 4] = rand();
    sSeed[i * 4 + 1] = rand();
    sSeed[i * 4 + 2] = rand();
    sSeed[i * 4 + 3] = rand();
    // Speed x shutter: about 0.3-0.7 m at full storm speed.
    sShape[i * 3] = 0.25 + 0.35 * rand();
    sShape[i * 3 + 1] = 0.004 + 0.008 * rand();
    // 90% in the saltation layer (lowest 2 m, most near the sand), the rest up to 5 m.
    sShape[i * 3 + 2] = rand() < 0.9 ? 0.05 + 1.95 * rand() * rand() : 2 + 3 * rand();
  }
  streakGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sSeed, 4));
  streakGeo.setAttribute('aShape', new THREE.InstancedBufferAttribute(sShape, 3));
  const ground = new THREE.Vector3();
  const streakMat = makeDustMaterial({
    name: 'storm-streaks',
    vertexShader: STREAK_VERT,
    fragmentShader: STREAK_FRAG,
    uniforms: {
      uGround: { value: ground },
      uPxScale: { value: 0.001 },
      uAlpha: { value: 0 },
      uAlbedo: { value: new THREE.Color('#D9B27C') },
    },
  });
  const streaks = new THREE.Mesh(streakGeo, streakMat);
  streaks.frustumCulled = false;
  streaks.renderOrder = 12;
  streaks.name = 'storm-streaks';
  streaks.visible = false;
  scene.add(streaks);

  // --- storm air slices ------------------------------------------------------------------
  const airGeo = new THREE.InstancedBufferGeometry();
  airGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  airGeo.setIndex([0, 1, 2, 0, 2, 3]);
  // Far to near, so each nearer slice blends over the farther ones.
  airGeo.setAttribute('aDist', new THREE.InstancedBufferAttribute(new Float32Array(SLICE_DIST.length), 1));
  const tanHalf = new THREE.Vector2(1, 1);
  const airMat = makeDustMaterial({
    name: 'storm-air',
    vertexShader: AIR_VERT,
    fragmentShader: AIR_FRAG,
    uniforms: { uGround: { value: ground }, uTanHalf: { value: tanHalf }, uAlpha: { value: 0 } },
  });
  airMat.depthTest = true;
  const air = new THREE.Mesh(airGeo, airMat);
  air.frustumCulled = false;
  air.renderOrder = 10;
  air.name = 'storm-air';
  air.visible = false;
  scene.add(air);
  function setSlices(n) {
    const a = airGeo.getAttribute('aDist');
    for (let i = 0; i < n; i++) a.array[i] = SLICE_DIST[n - 1 - i];
    a.needsUpdate = true;
    airGeo.instanceCount = n;
  }

  // --- dust billows: CPU-placed so each knows the ground under it ----------------------------
  const puffGeo = new THREE.InstancedBufferGeometry();
  puffGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  puffGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const aPuffPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aPuffShape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  puffGeo.setAttribute('aPos', aPuffPos);
  puffGeo.setAttribute('aShape', aPuffShape);
  const puffState = [];
  /** Assign the first `n` puffs to rows by share (re-run when the budget changes). */
  function assignRows(n) {
    let k = 0;
    PUFF_ROWS.forEach((row, ri) => {
      const m = ri === PUFF_ROWS.length - 1 ? n - k : Math.round(n * row.share);
      for (let j = 0; j < m && k < n; j++, k++) {
        const p = puffState[k];
        p.row = row;
        p.ox = rand() * row.box;
        p.oz = rand() * row.box;
        p.size = row.size[0] + (row.size[1] - row.size[0]) * rand();
      }
    });
  }
  for (let i = 0; i < MAX_PUFFS; i++) {
    puffState.push({ row: PUFF_ROWS[0], ox: 0, oz: 0, size: 6, seed: rand(), speed: 0.55 + 0.35 * rand(), x: 0, y: 0, z: 0, g: 0, d2: 0, a: 0, s: 0 });
  }
  const puffOrder = new Int32Array(MAX_PUFFS);
  // Billows are denser than the air between them and the camera: a lighter share of the fog.
  const sharedFog = fogUniforms().swFogParams.value;
  const puffFog = { value: { x: 0, y: 0, z: 0, w: 1 } };
  const puffMat = makeDustMaterial({ name: 'storm-volumes', vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG, uniforms: { uAlpha: { value: 0 } } });
  puffMat.uniforms.swFogParams = puffFog;
  const puffs = new THREE.Mesh(puffGeo, puffMat);
  puffs.frustumCulled = false;
  puffs.renderOrder = 11;
  puffs.name = 'storm-volumes';
  puffs.visible = false;
  scene.add(puffs);

  /** Drift the billows with the wind, wrapped per row around the camera, sat on the terrain, sorted far to near. */
  function updatePuffs(dt) {
    const n = budget().puffs;
    const cx = camera.position.x;
    const cz = camera.position.z;
    const sp = 8 + 20 * wind.strength;
    for (let i = 0; i < n; i++) {
      const p = puffState[i];
      const B = p.row.box;
      const half = B / 2;
      p.ox += wind.dir.x * sp * p.speed * dt;
      p.oz += wind.dir.y * sp * p.speed * dt;
      const rx = ((((p.ox - cx) % B) + B) % B) - half;
      const rz = ((((p.oz - cz) % B) + B) % B) - half;
      p.x = cx + rx;
      p.z = cz + rz;
      p.g = world.heightAt(p.x, p.z);
      const d = Math.hypot(rx, rz);
      // Never more than about a third of the screen height (overdraw cap).
      p.s = Math.min(p.size, 0.45 * Math.max(d, 1));
      p.y = p.g + p.s * 0.36;
      p.d2 = d * d;
      // Fade in past the row's inner edge and out at its wrap boundary, so nothing pops.
      const edge = 1 - smootherstep((Math.max(Math.abs(rx), Math.abs(rz)) / half - 0.7) / 0.3);
      p.a = edge * smootherstep((d - p.row.near * 0.7) / (p.row.near * 0.6));
      puffOrder[i] = i;
    }
    for (let i = 1; i < n; i++) {
      const k = puffOrder[i];
      let j = i - 1;
      while (j >= 0 && puffState[puffOrder[j]].d2 < puffState[k].d2) {
        puffOrder[j + 1] = puffOrder[j];
        j--;
      }
      puffOrder[j + 1] = k;
    }
    const P = aPuffPos.array;
    const S = aPuffShape.array;
    for (let i = 0; i < n; i++) {
      const p = puffState[puffOrder[i]];
      P[i * 4] = p.x;
      P[i * 4 + 1] = p.y;
      P[i * 4 + 2] = p.z;
      P[i * 4 + 3] = p.g;
      S[i * 4] = p.a > 0.002 ? p.s : 0;
      S[i * 4 + 1] = p.seed;
      S[i * 4 + 2] = p.a;
    }
    aPuffPos.needsUpdate = true;
    aPuffShape.needsUpdate = true;
  }

  // --- storm wall: sorted, lit dust lobes ------------------------------------------------
  const lobes = buildWallLobes(mulberry32(0x77a11));
  const NL = lobes.length;
  const wallGeo = new THREE.InstancedBufferGeometry();
  wallGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  wallGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const aLobe = new THREE.InstancedBufferAttribute(new Float32Array(NL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aLobeI = new THREE.InstancedBufferAttribute(new Float32Array(NL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  wallGeo.setAttribute('aLobe', aLobe);
  wallGeo.setAttribute('aLobeI', aLobeI);
  wallGeo.instanceCount = 0;
  const wallFog = { value: { x: 0, y: 0, z: 0, w: 1 } };
  const wallDir = new THREE.Vector3(1, 0, 0);
  /** Terrain height along the front, sampled every WALL_STEP m and refreshed a few times a second. */
  const WALL_HALF = 1300;
  const WALL_STEP = 200;
  const wallGround = new Float32Array(Math.round((2 * WALL_HALF) / WALL_STEP) + 1);
  let wallGroundTimer = 0;
  const wallNear = { value: 0 };
  const wallMat = makeDustMaterial({
    name: 'storm-wall',
    vertexShader: WALL_VERT,
    fragmentShader: WALL_FRAG,
    uniforms: { uAlbedo: { value: new THREE.Color('#B07A4A') }, uNear: wallNear, uWDir: { value: wallDir } },
  });
  wallMat.uniforms.swFogParams = wallFog;
  const wall = new THREE.Mesh(wallGeo, wallMat);
  wall.frustumCulled = false;
  wall.renderOrder = 9;
  const wallCenter = new THREE.Vector3();
  const wallDir2 = new THREE.Vector2(1, 0);
  const bodyAlpha = { value: 0 };
  const bodyGeo = new THREE.PlaneGeometry(2600, 1, 104, 10);
  bodyGeo.translate(0, 0.5, 0);
  const bodyMat = makeDustMaterial({
    name: 'storm-wall-body',
    vertexShader: BODY_VERT,
    fragmentShader: BODY_FRAG,
    side: THREE.DoubleSide,
    uniforms: {
      uCenter: { value: wallCenter },
      uDir: { value: wallDir2 },
      uWG: { value: wallGround },
      uAlbedo: wallMat.uniforms.uAlbedo,
      uAlpha: bodyAlpha,
      uNear: wallNear,
      uSeed: { value: 3.7 },
      uWDir: { value: wallDir },
    },
  });
  
  bodyMat.uniforms.swFogParams = wallFog;
  const wallBody = new THREE.Mesh(bodyGeo, bodyMat);
  wallBody.frustumCulled = false;
  wallBody.renderOrder = 8;
  wallBody.name = 'storm-wall';
  wallBody.visible = false;
  scene.add(wallBody);
  wall.name = 'storm-wall';
  wall.visible = false;
  scene.add(wall);
  const lobeX = new Float32Array(NL);
  const lobeY = new Float32Array(NL);
  const lobeZ = new Float32Array(NL);
  const lobeS = new Float32Array(NL);
  const lobeD2 = new Float32Array(NL);
  const lobeOrder = new Int32Array(NL);
  for (let i = 0; i < NL; i++) lobeOrder[i] = i;

  function applyBudget() {
    const b = budget();
    streakGeo.instanceCount = b.streaks;
    puffGeo.instanceCount = b.puffs;
    assignRows(b.puffs);
    setSlices(b.slices);
  }
  applyBudget();
  const offQuality = events.on('quality:change', applyBudget);
  const offComplete = events.on('game:complete', () => schedule.hold(STORM_TIMING.AFTER_COMPLETE));
  const offDebug = events.on('debug:storm', () => schedule.trigger());

  const push = world.windPush;
  /** @type {number|null} debug wind hold (0..1), or null for the natural wind */
  let windHold = null;
  const windState = { x: wind.strength || 0.4, v: 0 };
  let windSnap = true;
  if (ctx.debug) {
    /**
     * Hold the calm-weather wind strength (0..1) for screenshots; null releases it.
     * @param {number|null} strength
     */
    ctx.debug.wind = (strength) => {
      windHold = strength;
      windSnap = true;
    };
    /** End any storm or warning at once. */
    ctx.debug.calm = () => {
      if (schedule.calm()) events.emit('storm:end');
    };
  }
  const viewSize = new THREE.Vector2();
  let groundTimer = 0;
  const gn = new THREE.Vector3();

  /** Push the walking player downwind (displacement only), sheltered in the lee of rock. */
  function pushPlayer(dt, t, storm) {
    push.set(0, 0);
    if (storm <= 0) return;
    const p = ctx.state.player.position;
    const ux = p.x - wind.dir.x * 6;
    const uz = p.z - wind.dir.y * 6;
    const sheltered = world.surfaceAt(ux, uz) === 'rock' && world.heightAt(ux, uz) >= p.y + 1.5;
    const gust = 1 + 0.4 * Math.sin(t * 0.9) + 0.25 * noise.simplex(t * 2.3, 4.4);
    const v = pushSpeed(storm, gust, sheltered);
    push.set(wind.dir.x * v, wind.dir.y * v);
    if (ctx.state.mode === 'foot') {
      p.x += push.x * dt;
      p.z += push.y * dt;
    }
  }

  /** 0..1 shade the approaching front casts on the land ahead of it (see `afterSky`). */
  let frontShade = 0;

  /** Place, light-shade, fade and sort the storm wall's lobes. */
  function updateWall(dist, warning, storm, t) {
    const show = budget().wall && Number.isFinite(dist) && dist > -400 && storm < 0.75;
    wall.visible = show;
    wallBody.visible = show;
    if (!show) {
      frontShade = 0;
      return;
    }
    const p = ctx.state.mode === 'title' ? camera.position : ctx.state.player.position;
    const wx = wind.dir.x;
    const wz = wind.dir.y;
    const sx = -wz;
    const sz = wx;
    const cx = p.x - wx * dist;
    const cz = p.z - wz * dist;
    wallDir.set(wx, 0, wz);
    wallDir2.set(wx, wz);
    wallCenter.set(cx, 0, cz);
    wallGroundTimer -= 1;
    if (wallGroundTimer <= 0) {
      wallGroundTimer = 8;
      for (let i = 0; i < wallGround.length; i++) {
        const u = -WALL_HALF + i * WALL_STEP;
        const bow = 0.00011 * u * u + 20;
        wallGround[i] = world.heightAt(cx + sx * u - wx * bow, cz + sz * u - wz * bow);
      }
    }
    const alpha = smootherstep(warning * 6) * (1 - smootherstep(storm / 0.75));
    wallNear.value = smootherstep((450 - dist) / 400);
    // The front's shadow runs ahead of it: the land darkens as the wall looms.
    frontShade = alpha * smootherstep((1100 - dist) / 1000);
    bodyAlpha.value = alpha * smootherstep((dist + 60) / 160);
    const cam = camera.position;
    for (let i = 0; i < NL; i++) {
      const L = lobes[i];
      const bow = 0.00011 * L.u * L.u;
      const back = L.d + bow;
      // Boil: lobes swell and rise a little, each on its own slow cycle.
      const s = L.size * (1 + 0.06 * Math.sin(t * 0.07 + L.seed * 3.1));
      lobeX[i] = cx + sx * L.u - wx * back;
      lobeZ[i] = cz + sz * L.u - wz * back;
      const gi = Math.min(wallGround.length - 1.001, Math.max(0, (L.u + WALL_HALF) / WALL_STEP));
      const g0 = Math.floor(gi);
      const gy = wallGround[g0] + (wallGround[g0 + 1] - wallGround[g0]) * (gi - g0);
      lobeY[i] = gy + L.y + 10 * Math.sin(t * 0.045 + L.seed);
      lobeS[i] = s;
      lobeD2[i] = (lobeX[i] - cam.x) ** 2 + (lobeY[i] - cam.y) ** 2 + (lobeZ[i] - cam.z) ** 2;
    }
    for (let i = 1; i < NL; i++) {
      const k = lobeOrder[i];
      let j = i - 1;
      while (j >= 0 && lobeD2[lobeOrder[j]] < lobeD2[k]) {
        lobeOrder[j + 1] = lobeOrder[j];
        j--;
      }
      lobeOrder[j + 1] = k;
    }
    const A = aLobe.array;
    const I = aLobeI.array;
    for (let i = 0; i < NL; i++) {
      const k = lobeOrder[i];
      const L = lobes[k];
      // Lobes behind the camera's side of the front line (already passed) are dropped.
      const ahead = (lobeX[k] - p.x) * -wx + (lobeZ[k] - p.z) * -wz;
      const a = alpha * smootherstep((ahead + 60) / 120);
      A[i * 4] = lobeX[k];
      A[i * 4 + 1] = lobeY[k];
      A[i * 4 + 2] = lobeZ[k];
      A[i * 4 + 3] = a > 0.003 ? lobeS[k] : 0;
      I[i * 4] = L.seed;
      I[i * 4 + 1] = L.shade;
      I[i * 4 + 2] = a;
      I[i * 4 + 3] = L.hgt;
    }
    wallGeo.instanceCount = NL;
    aLobe.needsUpdate = true;
    aLobeI.needsUpdate = true;
  }

  const fogTerms = { storm: 0, warning: 0, wallDist: Infinity, gust: 0 };

  return {
    /** Read-only view of the scheduler (phase, countdown, storm, warning, windBoost). */
    schedule,
    /** Storm push on the player, m/s (same object as `ctx.world.windPush`). */
    push,
    /** Start a storm now (PLAN 6.4 contract name). */
    startStorm() {
      schedule.trigger();
    },
    /**
     * Start a storm.
     * @param {number} [duration=75] seconds from ramp start to end
     * @param {number} [warning=0] seconds of warning (wind rises, the wall rolls in) first
     */
    triggerStorm(duration = 75, warning = 0) {
      schedule.trigger(duration, warning);
    },
    /**
     * After the sky has lit the frame: dim sun and ambient under an approaching wall (the
     * sky owns the lights and rewrites them every frame, so this runs after it).
     */
    afterSky() {
      if (frontShade <= 0.001) return;
      const sky = ctx.systems?.world?.sky;
      const k = frontShade;
      if (sky?.sun) sky.sun.intensity *= 1 - 0.55 * k;
      if (sky?.hemi) sky.hemi.intensity *= 1 - 0.3 * k;
      world.sunColor?.multiplyScalar?.(1 - 0.55 * k);
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const ev = schedule.update(dt, PLAYING.has(ctx.state.mode));
      if (ev === 'start') events.emit('storm:start');
      else if (ev === 'end') events.emit('storm:end');
      const storm = schedule.storm;
      const warning = schedule.warning;
      world.storm = storm;
      world.stormWarning = warning;

      // Wind: wanders around the prevailing direction; breathes and gusts; rises before a storm.
      const ang = BASE_ANGLE + 0.18 * noise.simplex(t * 0.004, 1.3) + 0.05 * noise.simplex(t * 0.05, 7.1);
      wind.dir.set(Math.cos(ang), Math.sin(ang));
      const breath = 0.42 + 0.2 * noise.simplex(t * 0.012, 3.7);
      const gust = Math.max(0, noise.simplex(t * 0.18, 9.2)) * 0.35 + Math.max(0, noise.simplex(t * 0.7, 2.1)) * 0.1;
      const calm = Math.min(1, Math.max(0, windHold === null ? breath + gust : windHold + 0.6 * gust - 0.1));
      const target = Math.min(1, calm + (1 - calm) * schedule.windBoost);
      if (windSnap) {
        windState.x = target;
        windState.v = 0;
        windSnap = false;
      }
      wind.strength = Math.min(1, Math.max(0, dampToward(windState, target, Math.min(dt, 0.05))));
      advanceDustFlow(dt, wind);

      pushPlayer(dt, t, storm);

      groundTimer -= dt;
      if (groundTimer <= 0) {
        groundTimer = 0.2;
        world.normalAt(camera.position.x, camera.position.z, gn);
        const ny = Math.max(gn.y, 0.3);
        ground.set(world.heightAt(camera.position.x, camera.position.z), -gn.x / ny, -gn.z / ny);
      }
      refreshDustLighting(ctx, t);
      ctx.renderer.getSize(viewSize);
      const pxScale = 2 / (camera.projectionMatrix.elements[5] * Math.max(1, viewSize.y));

      streaks.visible = storm > 0.01;
      streakMat.uniforms.uAlpha.value = 0.4 * smootherstep(storm * 1.3);
      streakMat.uniforms.uPxScale.value = pxScale;
      air.visible = storm > 0.01;
      airMat.uniforms.uAlpha.value = 0.42 * smootherstep(storm * 1.2);
      const th = 1 / camera.projectionMatrix.elements[5];
      tanHalf.set(th * camera.aspect, th);
      puffs.visible = storm > 0.01;
      puffMat.uniforms.uAlpha.value = 0.75 * smootherstep(storm * 1.25);
      if (puffs.visible) updatePuffs(dt);

      updateWall(wallDistance(schedule), warning, storm, t);
    },
    /**
     * Storm atmosphere, after the sky has written this frame's fog: warning haze, the dust ahead
     * of the front, gusting visibility. Publishes `ctx.world.stormFog`. Called once per frame
     * by the ambient system (same package), which runs after the world composite.
     * @param {number} dt
     * @param {number} t
     */
    lateUpdate(dt, t) {
      const storm = schedule.storm;
      fogTerms.storm = storm;
      fogTerms.warning = schedule.warning;
      fogTerms.wallDist = wallDistance(schedule);
      fogTerms.gust = 0.75 * noise.simplex(t * 0.13, 5.5) + 0.25 * noise.simplex(t * 0.47, 1.9);
      const { mul, add } = stormFogTerms(fogTerms);
      sharedFog.x = sharedFog.x * mul + add;
      if (scene.fog && 'density' in scene.fog) scene.fog.density = sharedFog.x;
      world.stormFog.density = sharedFog.x;
      world.stormFog.color.copy(scene.fog ? scene.fog.color : world.fogColor);
      // Billows and the wall keep their own colour through a lighter share of the haze.
      const pf = puffFog.value;
      pf.x = sharedFog.x * 0.42;
      pf.y = sharedFog.y;
      pf.z = sharedFog.z;
      pf.w = sharedFog.w;
      const wf = wallFog.value;
      wf.x = sharedFog.x * (0.3 + 0.7 * Math.max(storm, wallNear.value));
      wf.y = sharedFog.y;
      wf.z = sharedFog.z;
      wf.w = sharedFog.w;
    },
    dispose() {
      offQuality();
      offComplete();
      offDebug();
      scene.remove(streaks, air, puffs, wall, wallBody);
      bodyGeo.dispose();
      bodyMat.dispose();
      airGeo.dispose();
      airMat.dispose();
      streakGeo.dispose();
      streakMat.dispose();
      puffGeo.dispose();
      puffMat.dispose();
      wallGeo.dispose();
      wallMat.dispose();
    },
  };
}
