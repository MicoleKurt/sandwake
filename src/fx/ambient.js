/**
 * Ambient life and air: what makes clear desert air move and gives the world its scale.
 *
 * - Ground drift: instanced, ground-hugging wisps of saltating sand, 3-8 m long and a hand
 *   tall, spawned in travelling gust fronts and carried downwind (taller and denser in storms).
 * - Crest streamers: contiguous lit sheets of spindrift peeling off the knife edge of the nearest
 *   dune crests and arcing over the slip face.
 * - Dust devils: swirling, banded, self-shadowed columns with an orbiting debris skirt and a soft
 *   ground shadow, wandering the flats in the heat of the day.
 * - Birds: a few large soaring birds circling a thermal near the viewer, towards the highest
 *   rock landmark in view.
 * - Motes: floating dust near the camera that lights up only when looking toward a low sun.
 *
 * Also exports the shared dust shading used by the storm visuals in `world/weather.js`
 * (same package): `makeDustMaterial`, `refreshDustLighting`, `advanceDustFlow`, `qualityName`.
 * Every noise lookup samples one baked, tiling 3D noise texture (no per-pixel hash noise), and
 * every motion phase is integrated on the CPU (`createDustFlow`) so a change in wind speed never
 * multiplies total play time.
 * Debug (with `?debug=1`): `ctx.debug.dustDevil(distance)` spawns a dust devil ahead of the camera.
 * @module fx/ambient
 */
import * as THREE from 'three';
import { fogUniforms } from '../world/sky.js';
import { mulberry32 } from '../core/rng.js';
import { createNoise } from '../core/noise.js';
import { sampleTerrain } from '../world/heightfield.js';
import { REGION_INDEX } from '../world/regions.js';
import { createGroundCover } from '../world/props/groundCover.js';

// ---------------------------------------------------------------------------------------
// Baked tiling noise

/**
 * Bake a tiling 3D value-noise volume (quintic interpolation of a periodic random lattice).
 * @param {number} n voxels per side
 * @param {number} period lattice cells per side (the tile repeats every `period` noise units)
 * @param {number} seed
 * @returns {Uint8Array} n^3 bytes, x fastest
 */
export function bakeNoise3D(n = 64, period = 8, seed = 0x6a09e667) {
  const rnd = mulberry32(seed);
  const P = period;
  const lat = new Float32Array(P * P * P);
  for (let i = 0; i < lat.length; i++) lat[i] = rnd();
  const i0 = new Int32Array(n);
  const i1 = new Int32Array(n);
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * P) / n;
    const f = Math.floor(x);
    const t = x - f;
    i0[i] = f % P;
    i1[i] = (f + 1) % P;
    w[i] = t * t * t * (t * (t * 6 - 15) + 10);
  }
  const out = new Uint8Array(n * n * n);
  let o = 0;
  for (let z = 0; z < n; z++) {
    const z0 = i0[z] * P * P;
    const z1 = i1[z] * P * P;
    const wz = w[z];
    for (let y = 0; y < n; y++) {
      const y0 = i0[y] * P;
      const y1 = i1[y] * P;
      const wy = w[y];
      for (let x = 0; x < n; x++) {
        const x0 = i0[x];
        const x1 = i1[x];
        const wx = w[x];
        const a = lat[z0 + y0 + x0] + (lat[z0 + y0 + x1] - lat[z0 + y0 + x0]) * wx;
        const b = lat[z0 + y1 + x0] + (lat[z0 + y1 + x1] - lat[z0 + y1 + x0]) * wx;
        const c = lat[z1 + y0 + x0] + (lat[z1 + y0 + x1] - lat[z1 + y0 + x0]) * wx;
        const d = lat[z1 + y1 + x0] + (lat[z1 + y1 + x1] - lat[z1 + y1 + x0]) * wx;
        const ab = a + (b - a) * wy;
        const cd = c + (d - c) * wy;
        out[o++] = Math.round((ab + (cd - ab) * wz) * 255);
      }
    }
  }
  return out;
}

/** @type {THREE.Data3DTexture|null} */
let noiseTexture = null;
function getNoiseTexture() {
  if (noiseTexture) return noiseTexture;
  const N = 64;
  noiseTexture = new THREE.Data3DTexture(bakeNoise3D(N, 8), N, N, N);
  noiseTexture.format = THREE.RedFormat;
  noiseTexture.type = THREE.UnsignedByteType;
  noiseTexture.minFilter = THREE.LinearFilter;
  noiseTexture.magFilter = THREE.LinearFilter;
  noiseTexture.wrapS = THREE.RepeatWrapping;
  noiseTexture.wrapT = THREE.RepeatWrapping;
  noiseTexture.wrapR = THREE.RepeatWrapping;
  noiseTexture.unpackAlignment = 1;
  noiseTexture.generateMipmaps = false;
  noiseTexture.needsUpdate = true;
  return noiseTexture;
}

// ---------------------------------------------------------------------------------------
// Wind flow: motion phases integrated on the CPU

/** Storm streak box (m, xz) and floating-mote box (m), shared with the shaders. */
export const STREAK_BOX = 30;
export const MOTE_BOX = 16;
/** Storm air: the slice noise tiles every AIR_PERIOD m, so its flow offset wraps there. */
export const AIR_PERIOD = 256;
/** Sand streak speed (m/s) for a wind strength 0..1. */
export const streakSpeed = (w) => 8 + 20 * w;
/** Crest streamer flow speed (m/s). */
export const streamerSpeed = (w) => 4 + 9 * w;
/** Floating mote drift speed (m/s). */
export const moteSpeed = (w) => 0.4 + 0.8 * w;

const wrapTo = (v, p) => v - Math.floor(v / p) * p;

/**
 * Wind-driven motion offsets, advanced by `speed * dt` each frame (never `time * speed`, which
 * would jump whenever the wind changes). Position offsets wrap at 4 boxes: the shaders scale them
 * by per-instance speed classes that are multiples of 1/4, so the wrap never shows.
 * @returns {{ streak: {x: number, z: number}, mote: {x: number, y: number, z: number},
 *   streamer: number, step: (dt: number, dirX: number, dirZ: number, strength: number) => void }}
 */
export function createDustFlow() {
  const flow = {
    streak: { x: 0, z: 0 },
    mote: { x: 0, y: 0, z: 0 },
    air: { x: 0, z: 0 },
    streamer: 0,
    step(dt, dirX, dirZ, strength) {
      if (!(dt > 0)) return;
      const ss = streakSpeed(strength) * dt;
      flow.streak.x = wrapTo(flow.streak.x + dirX * ss, 4 * STREAK_BOX);
      flow.streak.z = wrapTo(flow.streak.z + dirZ * ss, 4 * STREAK_BOX);
      flow.air.x = wrapTo(flow.air.x + dirX * ss * 0.8, AIR_PERIOD);
      flow.air.z = wrapTo(flow.air.z + dirZ * ss * 0.8, AIR_PERIOD);
      const ms = moteSpeed(strength) * dt;
      flow.mote.x = wrapTo(flow.mote.x + dirX * ms, 4 * MOTE_BOX);
      flow.mote.y = wrapTo(flow.mote.y + 0.05 * ms, 4 * MOTE_BOX);
      flow.mote.z = wrapTo(flow.mote.z + dirZ * ms, 4 * MOTE_BOX);
      flow.streamer += streamerSpeed(strength) * dt;
    },
  };
  return flow;
}

// ---------------------------------------------------------------------------------------
// Shared dust shading

/** Lighting, noise and flow uniforms shared by identity across every dust material. */
const LIGHT = {
  uSunCol: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSkyAmb: { value: new THREE.Color() },
  uGroundAmb: { value: new THREE.Color() },
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector3(1, 0, 0.4) },
  uStorm: { value: 0 },
  uNoise3: { value: /** @type {THREE.Data3DTexture|null} */ (null) },
  uFlowStreak: { value: new THREE.Vector2() },
  uFlowMote: { value: new THREE.Vector3() },
  uFlowAir: { value: new THREE.Vector2() },
  uPhStreamer: { value: 0 },
};
const FLOW = createDustFlow();

/**
 * Advance the shared wind-flow phases by one frame. Call exactly once per frame (the weather
 * system does, right after it updates the wind).
 * @param {number} dt
 * @param {{dir: THREE.Vector2, strength: number}} wind
 */
export function advanceDustFlow(dt, wind) {
  FLOW.step(dt, wind.dir.x, wind.dir.y, wind.strength);
  LIGHT.uFlowStreak.value.set(FLOW.streak.x, FLOW.streak.z);
  LIGHT.uFlowMote.value.set(FLOW.mote.x, FLOW.mote.y, FLOW.mote.z);
  LIGHT.uFlowAir.value.set(FLOW.air.x, FLOW.air.z);
  // Bounded for float precision: the streamer noise tiles every 32 m of phase (0.25 x 32 = 8).
  LIGHT.uPhStreamer.value = wrapTo(FLOW.streamer, 32 * 4096);
}

/**
 * GLSL shared by dust materials: lighting uniforms, baked value noise and fBm, and `dustShade`,
 * a cheap single-scattering model for thin dust (wrap-lit body, self-shadowed thick core,
 * Henyey-Greenstein forward glow on thin edges when backlit). Radiance convention matches
 * the particle system: `albedo * (ambient + sun * ...) / PI`.
 */
const DUST_GLSL = /* glsl */ `
uniform vec3 uSunCol;
uniform vec3 uSunDir;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform float uTime;
uniform vec3 uWind;
uniform float uStorm;
uniform highp sampler3D uNoise3;
uniform vec2 uFlowStreak;
uniform vec3 uFlowMote;
uniform vec2 uFlowAir;
uniform float uPhStreamer;
varying vec3 vDustRay;
#define DUST_RAY vDustRay = mvPosition.xyz * mat3( viewMatrix );
// Value noise with unit lattice spacing, from the baked volume (tiles every 8 units).
float dnoise( vec3 p ) {
	return texture( uNoise3, p * 0.125 ).r;
}
float dfbm( vec3 p ) {
	float s = 0.5 * dnoise( p );
	s += 0.25 * dnoise( p * 2.0 + vec3( 1.7, 9.2, 3.1 ) );
	s += 0.125 * dnoise( p * 4.0 + vec3( 5.3, 2.8, 7.7 ) );
	s += 0.0625 * dnoise( p * 8.0 + vec3( 3.1, 6.4, 1.9 ) );
	return s / 0.9375;
}
float dfbm2( vec3 p ) {
	return ( 0.5 * dnoise( p ) + 0.25 * dnoise( p * 2.0 + vec3( 1.7, 9.2, 3.1 ) ) ) / 0.75;
}
float dPhase( float mu, float g ) {
	float g2 = g * g;
	return ( 1.0 - g2 ) / pow( max( 1.0 + g2 - 2.0 * g * mu, 1e-3 ), 1.5 );
}
vec3 dustShade( vec3 albedo, vec3 n, vec3 rd, float dens, float sunVis ) {
	float wrapL = clamp( dot( n, uSunDir ) * 0.6 + 0.4, 0.0, 1.0 );
	float ph = dPhase( dot( rd, uSunDir ), 0.55 );
	vec3 amb = mix( uGroundAmb, uSkyAmb, clamp( n.y * 0.5 + 0.5, 0.0, 1.0 ) );
	vec3 sun = uSunCol * sunVis * ( wrapL * mix( 1.0, 0.45, dens ) + 0.3 * ph * ( 1.0 - dens ) );
	return albedo * ( amb + sun ) * 0.3183;
}
// Airborne sand is never much brighter than the lit sand it came off: at most 1.3 times the
// luminance of flat sand of this albedo under the current sun (or ring-light) and sky, so
// streaks do not glow white at night or as bright lines at sunset.
vec3 dustCap( vec3 col, vec3 albedo ) {
	vec3 lit = albedo * ( uSkyAmb + uSunCol * max( uSunDir.y, 0.0 ) ) * 0.3183;
	const vec3 LUM = vec3( 0.2126, 0.7152, 0.0722 );
	float lc = dot( col, LUM );
	return col * min( 1.0, 1.3 * dot( lit, LUM ) / max( lc, 1e-5 ) );
}
`;

/**
 * Resolved quality preset name.
 * @param {import('../main.js').Ctx} ctx
 * @returns {'low'|'medium'|'high'|'ultra'}
 */
export function qualityName(ctx) {
  return /** @type {any} */ (ctx.quality.preset || 'medium');
}

/**
 * Update the shared dust lighting from the sky (sun or ring-light, hemisphere ambient),
 * wind and storm. Cheap; safe to call more than once per frame.
 * @param {import('../main.js').Ctx} ctx
 * @param {number} t elapsed seconds (only drives constant-rate motion; never wrapped)
 */
export function refreshDustLighting(ctx, t) {
  const { world } = ctx;
  const sky = ctx.systems.world?.sky;
  LIGHT.uSunCol.value.copy(world.sunColor);
  if (sky?.sun) LIGHT.uSunDir.value.subVectors(sky.sun.position, sky.sun.target.position).normalize();
  else LIGHT.uSunDir.value.copy(world.sunDir);
  if (sky?.hemi) {
    LIGHT.uSkyAmb.value.copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
    LIGHT.uGroundAmb.value.copy(sky.hemi.groundColor).multiplyScalar(sky.hemi.intensity);
  }
  LIGHT.uTime.value = t;
  LIGHT.uWind.value.set(world.wind.dir.x, world.wind.dir.y, world.wind.strength);
  LIGHT.uStorm.value = world.storm;
}

/**
 * Create a transparent, fogged dust ShaderMaterial. The shared lighting uniforms, the noise
 * and `dustShade` are prepended to both shaders. Vertex shaders must define `mvPosition`, then
 * use `DUST_RAY` and `#include <fog_vertex>`; fragment shaders end with the tonemapping,
 * colorspace and fog chunks.
 * @param {{ name: string, vertexShader: string, fragmentShader: string,
 *   uniforms?: Record<string, {value: any}>, side?: THREE.Side, blending?: THREE.Blending }} opts
 * @returns {THREE.ShaderMaterial}
 */
export function makeDustMaterial(opts) {
  LIGHT.uNoise3.value = getNoiseTexture();
  return new THREE.ShaderMaterial({
    name: opts.name,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...fogUniforms(), ...LIGHT, ...(opts.uniforms || {}) },
    vertexShader: DUST_GLSL + opts.vertexShader,
    fragmentShader: DUST_GLSL + opts.fragmentShader,
    transparent: true,
    depthWrite: false,
    fog: true,
    side: opts.side ?? THREE.FrontSide,
    blending: opts.blending ?? THREE.NormalBlending,
  });
}

// ---------------------------------------------------------------------------------------
// Budgets

const BUDGET = {
  low: { wisps: 70, streamers: 12, devils: 1, birds: 5, motes: 0, probes: 4 },
  medium: { wisps: 140, streamers: 28, devils: 2, birds: 7, motes: 150, probes: 6 },
  high: { wisps: 240, streamers: 64, devils: 3, birds: 9, motes: 300, probes: 8 },
  ultra: { wisps: 340, streamers: 80, devils: 3, birds: 9, motes: 300, probes: 10 },
};
const MAX_WISPS = 340;
const MAX_STREAMERS = 80;
const MAX_DEVILS = 3;
const DEBRIS_PER_DEVIL = 8;
// Airborne dust is the pale, fine part of the sand under it (red on the Emberfall Shelf).
const DEVIL_SAND = '#C9AF8B';
const DEVIL_RED = '#B08A70';
const MAX_BIRDS = 9;
const MAX_MOTES = 300;

// ---------------------------------------------------------------------------------------
// Ground drift wisps

const WISP_VERT = /* glsl */ `
attribute vec4 aPos;    // centre x, ground y, z, seed
attribute vec4 aShape;  // length m, height m, alpha, slope along the wind (dy per m)
attribute vec2 aLife;   // age s, life s
uniform vec3 uPlayer;
uniform float uFar;
varying vec2 vUv;
varying float vSeed;
varying float vAge;
varying float vAlpha;
varying float vLen;
varying float vH;
#include <fog_pars_vertex>
void main() {
	vec3 W = normalize( vec3( uWind.x, 0.0, uWind.y ) );
	float L = aShape.x;
	float H = aShape.y;
	float along = position.x * L;
	// The bottom edge lies on the sand (following the slope along the wind); the sheet turns
	// about it to face the camera, but stays mostly upright so it never lies into the ground.
	vec3 base = aPos.xyz + W * along + vec3( 0.0, aShape.w * along + 0.02, 0.0 );
	// A vertical curtain along the wind: seen from above or along the wind it is edge-on and fades.
	vec3 p = base + vec3( 0.0, position.y * H, 0.0 );
	vec3 toCam = cameraPosition - aPos.xyz;
	float ul = abs( dot( normalize( toCam ), vec3( -W.z, 0.0, W.x ) ) );
	vec4 mvPosition = viewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	float life = clamp( aLife.x / aLife.y, 0.0, 1.0 );
	float lifeEnv = smoothstep( 0.0, 0.25, life ) * ( 1.0 - smoothstep( 0.55, 1.0, life ) );
	float dCam = length( p - cameraPosition );
	float facing = ul;
	// Never cut through the character or slap the lens.
	float dPl = length( base.xz - uPlayer.xz );
	vAlpha = aShape.z * lifeEnv * smoothstep( 2.5, 6.0, dCam ) * ( 1.0 - smoothstep( 0.7 * uFar, uFar, dCam ) )
		* smoothstep( 0.5, 0.85, facing ) * smoothstep( 0.9, 2.4, dPl );
	vUv = vec2( position.x + 0.5, position.y );
	vSeed = aPos.w;
	vAge = aLife.x;
	vLen = L;
	vH = H;
	DUST_RAY
	#include <fog_vertex>
}
`;

const WISP_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
varying vec2 vUv;
varying float vSeed;
varying float vAge;
varying float vAlpha;
varying float vLen;
varying float vH;
#include <fog_pars_fragment>
void main() {
	if ( vAlpha < 0.003 ) discard;
	float u = clamp( vUv.x, 0.0, 1.0 );
	float v = clamp( vUv.y, 0.0, 1.0 );
	float x = u * vLen;
	// Grains inside the wisp run ahead of the gust that carries it (a constant rate per wisp).
	float flow = vAge * 5.0;
	float n = dfbm( vec3( ( x - flow ) * 0.75, v * 2.0 + vSeed * 0.37, vSeed ) );
	float fil = dnoise( vec3( ( x - flow * 1.3 ) * 2.6, v * 6.0, vSeed + 4.0 ) );
	float along = smoothstep( 0.0, 0.35, u ) * smoothstep( 1.0, 0.7, u );
	// Soft where it meets the sand, torn and wispy at the top.
	// The top edge rises and falls along the wisp, so no edge is ever a straight line.
	float top = 0.45 + 0.55 * dnoise( vec3( ( x - flow ) * 0.5, vSeed, 1.7 ) );
	float vert = smoothstep( 0.0, 0.3, v ) * smoothstep( top, top * 0.35, v );
	float shape = along * vert;
	float d = smoothstep( 0.32, 0.66, n + 0.45 * ( shape - 0.5 ) ) * shape * mix( 0.45, 1.0, fil );
	float a = d * vAlpha;
	if ( a < 0.003 ) discard;
	vec3 rd = normalize( vDustRay );
	vec3 col = dustShade( uAlbedo, vec3( 0.0, 1.0, 0.0 ), rd, 0.2, 1.0 );
	// Thin airborne sand glows when backlit.
	col += uAlbedo * uSunCol * 0.3183 * 0.15 * dPhase( dot( rd, uSunDir ), 0.6 ) * ( 1.0 - d );
	col = dustCap( col, uAlbedo );
	#ifdef USE_FOG
		col = mix( col, fogColor * 1.18, 0.6 * uStorm );
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// Crest streamers

const STREAMER_VERT = /* glsl */ `
attribute vec4 aOrigin; // crest point xyz, seed
attribute vec4 aParam;  // length m, width along the crest m, intensity, lee drop (m per m)
varying vec2 vUv;
varying float vIntensity;
varying float vSeed;
varying float vLen;
#include <fog_pars_vertex>
void main() {
	vec3 W = normalize( vec3( uWind.x, 0.0, uWind.y ) );
	vec3 o = aOrigin.xyz;
	float L = aParam.x;
	float u = position.x;
	float d = u * L;
	vec3 toCam = normalize( cameraPosition - o );
	vec3 cs = cross( W, toCam );
	float csl = length( cs );
	vec3 side = csl > 1e-4 ? cs / csl : vec3( 0.0, 1.0, 0.0 );
	if ( side.y < 0.0 ) side = -side;
	// Seen along the wind (looking up at a crest it blows toward), the plume is a curtain spread
	// along the crest rather than a ribbon seen end-on.
	side = normalize( mix( vec3( -W.z, 0.0, W.x ), side, smoothstep( 0.15, 0.5, csl ) ) );
	// Jets off the knife edge, lifts a little, then arcs down over the slip face as it thins,
	// always staying above the lee surface (which falls at aParam.w per metre).
	float drop = aParam.w;
	vec3 p = o + W * d + vec3( 0.0, 0.12 + 0.22 * d * ( 1.0 - u ) - 0.55 * drop * d * u, 0.0 );
	// Seen side-on the plume is a couple of metres thick; seen along the wind it is as wide as
	// its share of the crest, so neighbouring instances join into one curtain.
	float thick = 0.5 + 0.11 * d;
	float span = mix( thick, aParam.y, length( side.xz ) );
	p += side * position.y * 0.5 * span;
	p.y += 0.5 * thick * abs( side.y );
	vec4 mvPosition = viewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = vec2( u, position.y );
	vSeed = aOrigin.w;
	vLen = L;
	// Soft fade near the lens instead of a hard cut-off: streamers can pass right by the camera.
	vIntensity = aParam.z * smoothstep( 10.0, 35.0, length( p - cameraPosition ) );
	DUST_RAY
	#include <fog_vertex>
}
`;

const STREAMER_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
varying vec2 vUv;
varying float vIntensity;
varying float vSeed;
varying float vLen;
#include <fog_pars_fragment>
void main() {
	float u = clamp( vUv.x, 0.0, 1.0 );
	float v = clamp( vUv.y, -1.0, 1.0 );
	float s = u * vLen - uPhStreamer;
	float n = dfbm( vec3( s * 0.25, v * 1.4 + vSeed, uTime * 0.3 + vSeed ) );
	float fil = dnoise( vec3( s * 0.9, v * 7.0, vSeed + 2.0 ) );
	float vv = 1.0 - v * v;
	// Densest right at the knife edge, thinning and tearing apart downwind.
	float env = smoothstep( 0.0, 0.05, u ) * pow( 1.0 - u, 1.25 ) * vv;
	float dens = smoothstep( 0.36, 0.72, n + 0.3 * ( env - 0.5 ) ) * mix( 0.45, 1.0, fil ) * env * vIntensity * 1.5;
	if ( dens < 0.004 ) discard;
	vec3 rd = normalize( vDustRay );
	vec3 col = dustShade( uAlbedo, vec3( 0.0, 1.0, 0.0 ), rd, 0.1, 1.0 );
	// Backlit spindrift: the forward-scatter lobe at full strength.
	col += uAlbedo * uSunCol * 0.3183 * 1.1 * dPhase( dot( rd, uSunDir ), 0.62 ) * ( 1.0 - min( dens, 1.0 ) );
	col = dustCap( col, uAlbedo );
	gl_FragColor = vec4( col, min( dens, 0.7 ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// Dust devils: column, orbiting debris, ground shadow

const DEVIL_VERT = /* glsl */ `
attribute vec4 aDevil;  // base xyz, seed
attribute vec4 aShape;  // height, base radius, intensity, lean
varying vec2 vUv;
varying float vSeed;
varying float vH;
varying float vIntensity;
varying vec3 vSide;
varying vec3 vFacing;
#include <fog_pars_vertex>
void main() {
	float h = aShape.x;
	float y = position.y;
	float seed = aDevil.w;
	vec2 W = uWind.xy;
	// Sways, and the upper column bends downwind (it lags the air above).
	vec2 sway = vec2( sin( uTime * 0.7 + seed + y * 3.0 ), cos( uTime * 0.53 + seed * 1.7 + y * 2.3 ) ) * y * y * h * 0.06
		+ W * aShape.w * h * ( 0.35 * y + 0.9 * y * y );
	vec3 axis = aDevil.xyz + vec3( sway.x, y * h, sway.y );
	// Narrow waist low down, a funnel that widens (but does not balloon) towards the top.
	float r = aShape.y * ( 0.55 + 0.6 * y + 1.6 * y * y );
	vec3 toCam = cameraPosition - axis;
	toCam.y = 0.0;
	vFacing = normalize( toCam + vec3( 1e-4, 0.0, 0.0 ) );
	vSide = vec3( -vFacing.z, 0.0, vFacing.x );
	vec3 p = axis + vSide * position.x * r;
	vec4 mvPosition = viewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy;
	vSeed = seed;
	vH = h;
	vIntensity = aShape.z;
	DUST_RAY
	#include <fog_vertex>
}
`;

const DEVIL_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
varying vec2 vUv;
varying float vSeed;
varying float vH;
varying float vIntensity;
varying vec3 vSide;
varying vec3 vFacing;
#include <fog_pars_fragment>
float devilDensity( float x, float y ) {
	float thick = sqrt( max( 1.0 - x * x, 0.0 ) ) * smoothstep( 1.0, 0.25, abs( x ) );
	float ang = asin( clamp( x, -1.0, 1.0 ) );
	// Two helical band layers rotating at different rates: the near side of the column sweeps
	// across the far side, which is what reads as rotation.
	float sw1 = ang * 0.9 + uTime * 2.6 - y * 7.0;
	float sw2 = -ang * 0.7 + uTime * 1.5 - y * 4.0;
	vec3 q = vec3( cos( sw1 ) * 1.3 + vSeed, y * vH / 7.0 - uTime * 1.4, sin( sw1 ) * 1.3 );
	float n = dfbm( q );
	float b1 = 0.5 + 0.5 * sin( sw1 * 2.0 + y * 13.0 + n * 6.0 );
	float b2 = 0.5 + 0.5 * sin( sw2 * 2.0 - y * 9.0 + n * 5.0 );
	// Dense, opaque base third; the top erodes into wisps rather than fading out.
	float core = 0.55 + 0.9 * exp( -y * 5.0 );
	float erode = 0.35 + 0.55 * smoothstep( 0.45, 1.0, y );
	float prof = smoothstep( 0.0, 0.03, y ) * smoothstep( 1.0, 0.85, y );
	return clamp( thick * prof * core * ( n * 2.1 - erode * 0.85 ) * ( 0.8 + 0.16 * b1 + 0.14 * b2 ), 0.0, 1.0 );
}
void main() {
	float x = vUv.x;
	float y = vUv.y;
	float d = devilDensity( x, y ) * vIntensity;
	if ( d < 0.004 ) discard;
	vec3 n = normalize( vSide * x + vFacing * sqrt( max( 1.0 - x * x, 0.0 ) ) + vec3( 0.0, 0.15, 0.0 ) );
	float sx = clamp( dot( uSunDir, vSide ), -1.0, 1.0 );
	float tap = devilDensity( clamp( x + sx * 0.45, -1.0, 1.0 ), min( y + 0.05, 1.0 ) );
	float sunVis = exp( -0.9 * tap * vIntensity );
	vec3 rd = normalize( vDustRay );
	vec3 col = dustCap( dustShade( uAlbedo, n, rd, d, sunVis ), uAlbedo );
	gl_FragColor = vec4( col, 0.82 * ( 1.0 - exp( -1.7 * d ) ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

const DEBRIS_VERT = /* glsl */ `
attribute vec4 aDeb;    // devil base xyz, seed
attribute vec4 aDebS;   // devil base radius, intensity, slot 0..1, unused
varying vec2 vUv;
varying float vSeed;
varying float vAlpha;
varying float vLow;
#include <fog_pars_vertex>
void main() {
	float r0 = aDebS.x;
	float k = aDebS.z;
	float seed = aDeb.w + k * 13.7;
	float f1 = fract( seed * 0.618 );
	float f2 = fract( seed * 0.382 + 0.3 );
	// Debris orbits the base, faster near the core, bobbing as it is flung out and falls back.
	float orbit = r0 * ( 1.2 + 2.2 * f1 );
	float ang = k * 6.2832 + uTime * ( 1.9 - 0.6 * f1 ) + aDeb.w;
	float lift = r0 * ( 0.25 + 0.7 * f2 ) * ( 0.75 + 0.25 * sin( uTime * 1.3 + seed ) );
	float size = r0 * ( 0.6 + 0.7 * f2 );
	vec3 c = aDeb.xyz + vec3( cos( ang ) * orbit, lift + 0.35 * size, sin( ang ) * orbit );
	vec4 mvPosition = viewMatrix * vec4( c, 1.0 );
	mvPosition.xy += position.xy * size;
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy * 2.0;
	vSeed = seed;
	vAlpha = aDebS.y;
	vLow = position.y + 0.5;
	DUST_RAY
	#include <fog_vertex>
}
`;

const DEBRIS_FRAG = /* glsl */ `
uniform vec3 uAlbedo;
varying vec2 vUv;
varying float vSeed;
varying float vAlpha;
varying float vLow;
#include <fog_pars_fragment>
void main() {
	vec2 p = vUv;
	float r2 = dot( p, p );
	float n = dfbm( vec3( p * 1.6 + vSeed, uTime * 0.5 + vSeed ) );
	float d = clamp( ( 1.0 - r2 ) * 1.1 + ( n - 0.55 ) * 2.6, 0.0, 1.0 ) * smoothstep( 0.0, 0.3, vLow );
	d *= vAlpha * 0.5;
	if ( d < 0.004 ) discard;
	vec3 rd = normalize( vDustRay );
	vec3 nn = normalize( vec3( p * 0.7, 0.8 ) * mat3( viewMatrix ) );
	vec3 col = dustShade( uAlbedo, nn, rd, d, 1.0 );
	gl_FragColor = vec4( col, d );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

const SHADOW_VERT = /* glsl */ `
attribute vec4 aDevil;
attribute vec4 aShape;
varying vec2 vUv;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
	// A soft shadow on the flat: the column projected away from the sun, densest at the base.
	vec2 away = -uSunDir.xz;
	float al = length( away );
	away = al > 1e-3 ? away / al : vec2( 1.0, 0.0 );
	float e = max( uSunDir.y, 0.15 );
	float len = min( aShape.x * al / e, aShape.x * 3.0 ) * 0.6 + aShape.y * 2.0;
	vec2 across = vec2( -away.y, away.x );
	float wdt = aShape.y * 2.4;
	vec2 xz = aDevil.xz + away * ( position.x + 0.5 ) * len - away * aShape.y + across * position.y * wdt;
	vec4 mvPosition = viewMatrix * vec4( xz.x, aDevil.y + 0.6, xz.y, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = vec2( position.x + 0.5, position.y * 2.0 );
	vAlpha = aShape.z * smoothstep( 0.05, 0.3, uSunDir.y );
	DUST_RAY
	#include <fog_vertex>
}
`;

const SHADOW_FRAG = /* glsl */ `
uniform vec3 uGroundAlbedo;
varying vec2 vUv;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
	float u = vUv.x;
	float w = vUv.y * mix( 1.0, 0.6, u );
	float n = dfbm( vec3( u * 3.0 - uTime * 0.4, vUv.y * 2.0, 7.0 ) );
	float a = vAlpha * 0.32 * ( 1.0 - smoothstep( 0.2, 1.0, abs( w ) ) ) * smoothstep( 0.0, 0.12, u ) * pow( max( 1.0 - u, 0.0 ), 1.5 ) * mix( 0.6, 1.2, n );
	if ( a < 0.003 ) discard;
	// The sand in shadow: sky light only.
	vec3 col = dustShade( uGroundAlbedo, vec3( 0.0, 1.0, 0.0 ), normalize( vDustRay ), 1.0, 0.0 );
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

// ---------------------------------------------------------------------------------------
// Motes

const MOTE_VERT = /* glsl */ `
attribute vec4 aSeed;
uniform float uBox;
uniform float uPx;
varying float vBright;
#include <fog_pars_vertex>
void main() {
	// Speed classes in quarters, so the flow offset (wrapped at 4 boxes) never jumps.
	float k = 0.5 + 0.25 * floor( aSeed.w * 3.999 );
	vec3 drift = uFlowMote * k
		+ 0.35 * vec3( sin( uTime * 0.3 + aSeed.w * 20.0 ), sin( uTime * 0.23 + aSeed.x * 17.0 ), cos( uTime * 0.27 + aSeed.y * 13.0 ) );
	vec3 rel = mod( aSeed.xyz * uBox + drift - cameraPosition, uBox ) - 0.5 * uBox;
	vec3 wp = cameraPosition + rel;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	float dist = length( rel );
	gl_PointSize = clamp( uPx * ( 0.6 + aSeed.w ) / dist, 1.0, 3.0 );
	vBright = smoothstep( 0.6, 1.5, dist ) * ( 1.0 - smoothstep( 0.35, 0.5, max( abs( rel.x ), max( abs( rel.y ), abs( rel.z ) ) ) / uBox ) );
	DUST_RAY
	#include <fog_vertex>
}
`;

const MOTE_FRAG = /* glsl */ `
varying float vBright;
#include <fog_pars_fragment>
void main() {
	vec2 c = gl_PointCoord * 2.0 - 1.0;
	float a = 1.0 - dot( c, c );
	if ( a <= 0.0 ) discard;
	float mu = dot( normalize( vDustRay ), uSunDir );
	float ph = dPhase( mu, 0.8 ) * smoothstep( 0.0, 0.1, uSunDir.y );
	vec3 col = uSunCol * ph * 0.02 * vBright * a * ( 1.0 - uStorm );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------------------

/**
 * Soaring-bird geometry, +Z forward, 2.5 m span: slim body, fanned tail, broad inner wing,
 * swept hand with five separated primary "fingers", and a slight dihedral.
 * `aWing` weights how far each vertex moves with the flap.
 * @returns {THREE.BufferGeometry}
 */
export function makeBirdGeometry() {
  const P = [];
  const Wt = [];
  const tri = (a, b, c) => {
    P.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    Wt.push(a[3], b[3], c[3]);
  };
  const dih = 0.13; // rise per metre of span
  // body (flat and keel) and tail fan
  const nose = [0, 0, 0.56, 0];
  const rump = [0, 0.01, -0.38, 0];
  tri(nose, [-0.09, 0.01, 0.12, 0], rump);
  tri(nose, rump, [0.09, 0.01, 0.12, 0]);
  tri(nose, [0, -0.11, 0.05, 0], rump);
  tri(rump, [-0.21, 0.01, -0.74, 0], [0, 0.01, -0.8, 0]);
  tri(rump, [0, 0.01, -0.8, 0], [0.21, 0.01, -0.74, 0]);
  for (const s of [-1, 1]) {
    const v = (x, z, w) => [x * s, dih * x + 0.02, z, w];
    const r1 = v(0.08, 0.2, 0);
    const r2 = v(0.08, -0.25, 0);
    const e1 = v(0.58, 0.25, 0.45);
    const e2 = v(0.58, -0.33, 0.45);
    const h1 = v(0.98, 0.09, 1.0);
    const h2 = v(0.96, -0.27, 1.0);
    tri(r1, e1, r2);
    tri(r2, e1, e2);
    tri(e1, h1, e2);
    tri(e2, h1, h2);
    // Five primaries, separated by slots, the leading ones longest.
    for (let i = 0; i < 5; i++) {
      const z0 = 0.08 - i * 0.07;
      const a = v(0.97, z0, 1.0);
      const b = v(0.97, z0 - 0.05, 1.0);
      const tip = v(1.27 - 0.035 * i, z0 - 0.04 - 0.025 * i, 1.25);
      tri(a, tip, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(Wt, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * Is (x, z) on a sand ridge? True when it is a local maximum across the ridge along either
 * wind axis (higher than both neighbours 4 m away, and at least 1 m above the lower one).
 * Writes the height and the downwind drop per metre (the slip face the streamer sinks over).
 * @param {{heightAt: (x: number, z: number) => number}} world
 * @param {number} x
 * @param {number} z
 * @param {number} wx wind direction x (unit)
 * @param {number} wz wind direction z (unit)
 * @param {{h: number, drop: number}} out
 * @returns {boolean}
 */
export function isCrest(world, x, z, wx, wz, out) {
  const h0 = world.heightAt(x, z);
  const hd = world.heightAt(x + wx * 4, z + wz * 4);
  const hu = world.heightAt(x - wx * 4, z - wz * 4);
  let ridge = h0 > Math.max(hd, hu) + 0.2 && h0 > Math.min(hd, hu) + 1.0;
  if (!ridge) {
    const ha = world.heightAt(x - wz * 4, z + wx * 4);
    const hb = world.heightAt(x + wz * 4, z - wx * 4);
    ridge = h0 > Math.max(ha, hb) + 0.2 && h0 > Math.min(ha, hb) + 1.0;
  }
  if (!ridge) return false;
  out.h = h0;
  out.drop = Math.min(0.7, Math.max(0.05, (h0 - hd) / 4));
  return true;
}

/**
 * Is (x, z) the crest of a big dune (look-props P8)? Uses the terrain's dune form size when
 * it reports one (TERRAIN_SAMPLE.form, interface I1: at least 6 m); until then, a drop of
 * 4 m or more within 12 m downwind. Small kerbs and swells never carry spindrift.
 * @param {{heightAt: (x: number, z: number) => number}} world
 * @param {number} x
 * @param {number} z
 * @param {number} wx
 * @param {number} wz
 * @returns {boolean}
 */
export function bigCrest(world, x, z, wx, wz) {
  const S = sampleTerrain(x, z);
  if (typeof S.form === 'number') return S.form >= 6;
  return world.heightAt(x, z) - world.heightAt(x + wx * 12, z + wz * 12) >= 4;
}

/**
 * Follow a crest line both ways from a crest point (steps across the wind, each re-centred on
 * the local high point along the wind) and collect up to `max` crest points, the start first.
 * @param {{heightAt: (x: number, z: number) => number}} world
 * @param {number} x
 * @param {number} z
 * @param {number} wx wind direction x (unit)
 * @param {number} wz wind direction z (unit)
 * @param {number} step spacing along the crest, m
 * @param {number} max
 * @param {{x: number, z: number, h: number, drop: number}[]} out filled in place
 * @returns {number} points written
 */
export function traceCrest(world, x, z, wx, wz, step, max, out) {
  const c = { h: 0, drop: 0 };
  if (!isCrest(world, x, z, wx, wz, c)) return 0;
  let n = 0;
  const put = (px, pz) => {
    const o = out[n++];
    o.x = px;
    o.z = pz;
    o.h = c.h;
    o.drop = c.drop;
  };
  put(x, z);
  const tx = -wz;
  const tz = wx;
  for (const dir of [1, -1]) {
    let px = x;
    let pz = z;
    for (let k = 0; k < 4 && n < max; k++) {
      px += tx * dir * step;
      pz += tz * dir * step;
      let best = -Infinity;
      let bs = 0;
      for (let s = -3; s <= 3; s += 1.5) {
        const h = world.heightAt(px + wx * s, pz + wz * s);
        if (h > best) {
          best = h;
          bs = s;
        }
      }
      px += wx * bs;
      pz += wz * bs;
      if (!isCrest(world, px, pz, wx, wz, c)) break;
      put(px, pz);
    }
  }
  return n;
}

/**
 * Move `cur` toward `target` by at most `maxStep` (m). Pure helper for the bird flock.
 * @param {{x: number, y: number, z: number}} cur mutated
 * @param {{x: number, y: number, z: number}} target
 * @param {number} maxStep
 */
export function glideToward(cur, target, maxStep) {
  const dx = target.x - cur.x;
  const dy = target.y - cur.y;
  const dz = target.z - cur.z;
  const d = Math.hypot(dx, dy, dz);
  if (d <= maxStep || d < 1e-9) {
    cur.x = target.x;
    cur.y = target.y;
    cur.z = target.z;
    return;
  }
  const k = maxStep / d;
  cur.x += dx * k;
  cur.y += dy * k;
  cur.z += dz * k;
}

/** Bird flock: thermal centre glides at no more than this speed (m/s). */
export const FLOCK_GLIDE = 12;

/**
 * Ambient system.
 * @param {import('../main.js').Ctx} ctx
 */
export function createAmbientSystem(ctx) {
  const { scene, world, camera, events } = ctx;
  const rand = mulberry32((world.seed ^ 0xa3b1e7) >>> 0);
  const gustNoise = createNoise(0x71c3);
  const budget = () => BUDGET[qualityName(ctx)] || BUDGET.medium;
  let frame = 0;

  // --- ground drift wisps --------------------------------------------------------------
  const wispGeo = new THREE.InstancedBufferGeometry();
  {
    const plane = new THREE.PlaneGeometry(1, 1, 6, 1);
    plane.translate(0, 0.5, 0);
    wispGeo.setIndex(plane.index);
    wispGeo.setAttribute('position', plane.getAttribute('position'));
  }
  const aWPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WISPS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aWShape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WISPS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aWLife = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WISPS * 2), 2).setUsage(THREE.DynamicDrawUsage);
  wispGeo.setAttribute('aPos', aWPos);
  wispGeo.setAttribute('aShape', aWShape);
  wispGeo.setAttribute('aLife', aWLife);
  wispGeo.instanceCount = 0;
  const wispPlayer = { value: new THREE.Vector3() };
  const wispFar = { value: 50 };
  const wispMat = makeDustMaterial({
    name: 'ground-drift',
    vertexShader: WISP_VERT,
    fragmentShader: WISP_FRAG,
    side: THREE.DoubleSide,
    uniforms: { uAlbedo: { value: new THREE.Color('#E6CCA2') }, uPlayer: wispPlayer, uFar: wispFar },
  });
  const wispMesh = new THREE.Mesh(wispGeo, wispMat);
  wispMesh.frustumCulled = false;
  wispMesh.renderOrder = 6;
  wispMesh.name = 'ground-drift';
  scene.add(wispMesh);
  const wisps = [];
  for (let i = 0; i < MAX_WISPS; i++) {
    wisps.push({ live: false, x: 0, y: 0, z: 0, seed: 0, len: 0, h: 0, alpha: 0, slope: 0, age: 0, life: 1, spd: 0 });
  }
  let gustTravel = 0;

  /** Gust field (0..1) at (x, z): patches travelling downwind faster than the sand they lift. */
  function gustAt(x, z, wx, wz) {
    const a = x * wx + z * wz - gustTravel;
    const b = -x * wz + z * wx;
    return 0.5 + 0.5 * gustNoise.simplex(a * 0.011, b * 0.017);
  }

  function updateWisps(dt, activity) {
    const b = budget();
    const wx = world.wind.dir.x;
    const wz = world.wind.dir.y;
    const storm = world.storm;
    const strength = world.wind.strength;
    gustTravel += (6 + 14 * strength) * 1.4 * dt;
    let live = 0;
    for (let i = 0; i < b.wisps; i++) if (wisps[i].live) live++;
    const target = Math.round(b.wisps * activity);
    let tries = Math.min(10, target - live);
    const cx = camera.position.x;
    const cz = camera.position.z;
    const reach = 55 + 10 * storm;
    // Most wisps start inside the view cone, where they can be seen.
    camera.getWorldDirection(camFwd);
    const fwdAng = Math.atan2(camFwd.z, camFwd.x);
    for (let i = 0; i < b.wisps && tries > 0; i++) {
      const w = wisps[i];
      if (w.live) continue;
      tries--;
      const ang = rand() < 0.85 ? fwdAng + (rand() - 0.5) * 2.4 : rand() * Math.PI * 2;
      const r = 3 + reach * rand() ** 1.3;
      // Spawn a little upwind so the drift carries them through the view.
      const x = cx + Math.cos(ang) * r - wx * 6;
      const z = cz + Math.sin(ang) * r - wz * 6;
      const sfc = world.surfaceAt(x, z);
      if (sfc !== 'sand' && sfc !== 'salt') continue;
      if (storm < 0.5 && gustAt(x, z, wx, wz) < 0.62 - 0.3 * strength) continue;
      w.live = true;
      w.seed = rand() * 50;
      w.len = (3 + 5 * rand()) * (1 + 0.5 * storm);
      w.h = (0.2 + 0.4 * rand()) * (1 + 1.6 * storm);
      w.alpha = (0.28 + 0.22 * rand()) * (sfc === 'salt' ? 0.6 : 1) + 0.15 * storm;
      w.life = 1.6 + 2.6 * rand();
      w.age = 0;
      w.spd = (0.45 + 0.3 * rand()) * (6 + 14 * strength);
      w.x = x;
      w.z = z;
      w.y = world.heightAt(x, z);
      const hf = world.heightAt(x + wx * w.len * 0.5, z + wz * w.len * 0.5);
      w.slope = (hf - w.y) / (w.len * 0.5);
    }
    let n = 0;
    const P = aWPos.array;
    const S = aWShape.array;
    const Lf = aWLife.array;
    for (let i = 0; i < b.wisps; i++) {
      const w = wisps[i];
      if (!w.live) continue;
      w.age += dt;
      const d2 = (w.x - cx) ** 2 + (w.z - cz) ** 2;
      if (w.age >= w.life || d2 > (reach + 20) ** 2) {
        w.live = false;
        continue;
      }
      const step = w.spd * dt;
      w.x += wx * step;
      w.z += wz * step;
      // Ground under it: one sample every fourth frame per wisp, the slope in between.
      if ((i + frame) % 4 === 0) w.y = world.heightAt(w.x, w.z);
      else w.y += w.slope * step;
      P[n * 4] = w.x;
      P[n * 4 + 1] = w.y;
      P[n * 4 + 2] = w.z;
      P[n * 4 + 3] = w.seed;
      S[n * 4] = w.len;
      S[n * 4 + 1] = w.h;
      S[n * 4 + 2] = w.alpha;
      S[n * 4 + 3] = w.slope;
      Lf[n * 2] = w.age;
      Lf[n * 2 + 1] = w.life;
      n++;
    }
    wispGeo.instanceCount = n;
    if (n > 0) {
      aWPos.needsUpdate = true;
      aWShape.needsUpdate = true;
      aWLife.needsUpdate = true;
    }
    wispFar.value = 48 + 22 * storm;
  }

  // --- crest streamers -----------------------------------------------------------------
  const strGeo = new THREE.InstancedBufferGeometry();
  {
    const seg = 16;
    const pos = [];
    const idx = [];
    for (let i = 0; i <= seg; i++) {
      pos.push(i / seg, -1, 0, i / seg, 1, 0);
      if (i < seg) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    }
    strGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    strGeo.setIndex(idx);
  }
  const aOrigin = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STREAMERS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aParam = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STREAMERS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  strGeo.setAttribute('aOrigin', aOrigin);
  strGeo.setAttribute('aParam', aParam);
  strGeo.instanceCount = 0;
  const strMat = makeDustMaterial({
    name: 'crest-streamers',
    vertexShader: STREAMER_VERT,
    fragmentShader: STREAMER_FRAG,
    side: THREE.DoubleSide,
    uniforms: { uAlbedo: { value: new THREE.Color('#E2C597') } },
  });
  const streamerMesh = new THREE.Mesh(strGeo, strMat);
  streamerMesh.frustumCulled = false;
  streamerMesh.renderOrder = 8;
  streamerMesh.name = 'crest-streamers';
  scene.add(streamerMesh);
  const streamers = [];
  for (let i = 0; i < MAX_STREAMERS; i++) {
    streamers.push({ live: false, x: 0, y: 0, z: 0, seed: 0, len: 0, width: 0, drop: 0, age: 0, life: 0 });
  }
  const CREST_STEP = 3.5;
  const crestPts = [];
  for (let i = 0; i < 9; i++) crestPts.push({ x: 0, z: 0, h: 0, drop: 0 });
  const cn = new THREE.Vector3();

  function probeCrests(n) {
    const wx = world.wind.dir.x;
    const wz = world.wind.dir.y;
    const maxLive = budget().streamers;
    for (let k = 0; k < n; k++) {
      let free = 0;
      for (let i = 0; i < maxLive; i++) if (!streamers[i].live) free++;
      if (free < 3) return;
      const ang = rand() * Math.PI * 2;
      // Near crests first: that is where spindrift reads.
      const r = 12 + 160 * rand() ** 1.6;
      let x = camera.position.x + Math.cos(ang) * r;
      let z = camera.position.z + Math.sin(ang) * r;
      if (world.surfaceAt(x, z) !== 'sand') continue;
      // Climb the slope to the nearest crest (steps shrink as the slope flattens).
      for (let s = 0; s < 12; s++) {
        world.normalAt(x, z, cn);
        const g = Math.hypot(cn.x, cn.z);
        if (g < 0.03) break;
        const step = Math.min(6, 30 * g);
        x -= (cn.x / g) * step;
        z -= (cn.z / g) * step;
      }
      if ((x - camera.position.x) ** 2 + (z - camera.position.z) ** 2 < 12 * 12) continue;
      if (!bigCrest(world, x, z, wx, wz)) continue;
      let near = false;
      for (const s of streamers) {
        if (s.live && (s.x - x) ** 2 + (s.z - z) ** 2 < 10 * 10) {
          near = true;
          break;
        }
      }
      if (near) continue;
      const m = traceCrest(world, x, z, wx, wz, CREST_STEP, Math.min(free, crestPts.length), crestPts);
      if (m < 2) continue;
      const life = 16 + 18 * rand();
      const len = 15 + 20 * rand();
      let slot = 0;
      for (let p = 0; p < m; p++) {
        while (slot < maxLive && streamers[slot].live) slot++;
        if (slot >= maxLive) break;
        const s = streamers[slot];
        const c = crestPts[p];
        s.live = true;
        s.x = c.x;
        s.y = c.h;
        s.z = c.z;
        s.seed = rand() * 50;
        s.len = len * (0.8 + 0.4 * rand());
        s.width = CREST_STEP * 2.2;
        s.drop = c.drop;
        s.age = 0;
        s.life = life;
      }
    }
  }

  // --- dust devils ---------------------------------------------------------------------
  const devilAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const devilShape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const colGeo = new THREE.InstancedBufferGeometry();
  {
    const seg = 40;
    const pos = [];
    const idx = [];
    for (let i = 0; i <= seg; i++) {
      pos.push(-1, i / seg, 0, 1, i / seg, 0);
      if (i < seg) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    colGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    colGeo.setIndex(idx);
  }
  colGeo.setAttribute('aDevil', devilAttr);
  colGeo.setAttribute('aShape', devilShape);
  colGeo.instanceCount = 0;
  const quad = () => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.instanceCount = 0;
    return g;
  };
  const debGeo = quad();
  const aDeb = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * DEBRIS_PER_DEVIL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aDebS = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEVILS * DEBRIS_PER_DEVIL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  debGeo.setAttribute('aDeb', aDeb);
  debGeo.setAttribute('aDebS', aDebS);
  const shadowGeo = quad();
  shadowGeo.setAttribute('aDevil', devilAttr);
  shadowGeo.setAttribute('aShape', devilShape);
  const devilAlbedo = { value: new THREE.Color(DEVIL_SAND) };
  /** Colour of the sand the newest devil stands on; the shared colour eases to it. */
  const devilTint = new THREE.Color(DEVIL_SAND);
  const devilRed = new THREE.Color(DEVIL_RED);
  const colMat = makeDustMaterial({
    name: 'dust-devil',
    vertexShader: DEVIL_VERT,
    fragmentShader: DEVIL_FRAG,
    side: THREE.DoubleSide,
    uniforms: { uAlbedo: devilAlbedo },
  });
  const debMat = makeDustMaterial({ name: 'dust-devil-debris', vertexShader: DEBRIS_VERT, fragmentShader: DEBRIS_FRAG, uniforms: { uAlbedo: devilAlbedo } });
  const shadowMat = makeDustMaterial({
    name: 'dust-devil-shadow',
    vertexShader: SHADOW_VERT,
    fragmentShader: SHADOW_FRAG,
    side: THREE.DoubleSide,
    uniforms: { uGroundAlbedo: { value: new THREE.Color('#D8C3A0') } },
  });
  shadowMat.polygonOffset = true;
  shadowMat.polygonOffsetFactor = -4;
  shadowMat.polygonOffsetUnits = -4;
  const colMesh = new THREE.Mesh(colGeo, colMat);
  const debMesh = new THREE.Mesh(debGeo, debMat);
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  for (const m of [shadowMesh, colMesh, debMesh]) {
    m.frustumCulled = false;
    m.name = 'dust-devil';
    scene.add(m);
  }
  shadowMesh.renderOrder = 4;
  colMesh.renderOrder = 7;
  debMesh.renderOrder = 8;
  const devils = [];
  for (let i = 0; i < MAX_DEVILS; i++) {
    devils.push({ live: false, x: 0, z: 0, y: 0, vx: 0, vz: 0, seed: 0, h: 0, r: 0, age: 0, life: 0, lean: 0, emit: 0 });
  }
  const nrm = new THREE.Vector3();

  /**
   * Spawn a dust devil at (x, z), or at a random flat spot 150-750 m away when omitted.
   * @returns {boolean} spawned
   */
  function spawnDevil(x, z) {
    const d = devils.find((v, i) => !v.live && i < budget().devils);
    if (!d) return false;
    if (x === undefined) {
      const ang = rand() * Math.PI * 2;
      const r = 150 + 600 * rand();
      const f = ctx.state.mode === 'title' ? camera.position : ctx.state.player.position;
      x = f.x + Math.cos(ang) * r;
      z = f.z + Math.sin(ang) * r;
      const s = world.surfaceAt(x, z);
      if ((s !== 'sand' && s !== 'salt') || world.normalAt(x, z, nrm).y < 0.97) return false;
    }
    d.live = true;
    d.x = x;
    d.z = z;
    d.y = world.heightAt(x, z);
    devilTint.set(DEVIL_SAND).lerp(devilRed, world.regionAt?.(x, z)?.weights?.[REGION_INDEX.emberfall] ?? 0);
    if (!devils.some((v) => v.live && v !== d)) devilAlbedo.value.copy(devilTint);
    d.seed = rand() * 40;
    d.h = 45 + 70 * rand();
    d.r = 3 + 3 * rand();
    d.age = 0;
    d.life = 30 + 40 * rand();
    d.lean = 0.08 + 0.1 * rand();
    const a = rand() * Math.PI * 2;
    d.vx = Math.cos(a) * 1.5;
    d.vz = Math.sin(a) * 1.5;
    return true;
  }

  // --- birds ---------------------------------------------------------------------------
  const birdGeo = makeBirdGeometry();
  const birdFlap = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BIRDS), 1).setUsage(THREE.DynamicDrawUsage);
  birdGeo.setAttribute('iFlap', birdFlap);
  const birdMat = new THREE.MeshStandardMaterial({ color: 0x3d2f26, roughness: 0.85, side: THREE.DoubleSide });
  birdMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWing;\nattribute float iFlap;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += aWing * iFlap;');
  };
  const birdMesh = new THREE.InstancedMesh(birdGeo, birdMat, MAX_BIRDS);
  birdMesh.name = 'birds';
  birdMesh.frustumCulled = false;
  birdMesh.count = 0;
  scene.add(birdMesh);
  const birds = [];
  for (let i = 0; i < MAX_BIRDS; i++) {
    const r = 22 + 38 * rand();
    birds.push({
      r,
      h: 18 * rand(),
      w: (10 + 3 * rand()) / r,
      dir: rand() < 0.75 ? 1 : -1,
      phase: rand() * Math.PI * 2,
      flapT: rand() * 20,
      scale: 1.05 + 0.2 * rand(),
    });
  }
  /** Highest rock landmark sampled so far (only replaced by a better one, or when out of range). */
  const anchor = { found: false, x: 0, y: 0, z: 0, score: -Infinity };
  /** Thermal the flock circles: `pos` glides toward `target` at no more than FLOCK_GLIDE m/s. */
  const flock = { placed: false, pos: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, has: false, behind: 0 };
  // A teleport or a fresh start moves the camera in one frame: the flock may start over with it.
  const resetFlock = () => {
    flock.placed = false;
    flock.has = false;
  };
  const offTeleport = events.on('player:teleport', resetFlock);
  const offStart = events.on('game:start', resetFlock);
  const camFwd = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();
  const bx = new THREE.Vector3();
  const by = new THREE.Vector3();
  const bz = new THREE.Vector3();
  const bs = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);

  function probeAnchor(n) {
    camera.getWorldDirection(camFwd);
    for (let k = 0; k < n; k++) {
      const ang = rand() * Math.PI * 2;
      const r = 250 + 900 * rand();
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      const x = camera.position.x + dx * r;
      const z = camera.position.z + dz * r;
      if (world.surfaceAt(x, z) !== 'rock') continue;
      const y = world.heightAt(x, z);
      const score = y + 140 * (dx * camFwd.x + dz * camFwd.z) - 0.04 * r;
      if (score > anchor.score) {
        anchor.found = true;
        anchor.score = score;
        anchor.x = x;
        anchor.y = y;
        anchor.z = z;
      }
    }
  }

  /** Pick a thermal 110-230 m from the viewer, towards the landmark (or ahead), 40-90 m up. */
  function viewDir(out) {
    // The camera system's yaw is current even before the camera object has been re-aimed.
    const yaw = ctx.systems.camera?.yaw;
    if (ctx.state.mode !== 'title' && typeof yaw === 'number') out.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    else camera.getWorldDirection(out);
    return out;
  }

  function chooseThermal() {
    viewDir(camFwd);
    let dx = camFwd.x;
    let dz = camFwd.z;
    const ax = anchor.x - camera.position.x;
    const az = anchor.z - camera.position.z;
    // Towards the landmark when it is roughly in view, else somewhere ahead.
    if (anchor.found && (ax * dx + az * dz) / (Math.hypot(ax, az) * Math.hypot(dx, dz) || 1) > 0.5) {
      dx = ax;
      dz = az;
    } else {
      const a = (rand() - 0.5) * 1.6;
      const c = Math.cos(a);
      const s = Math.sin(a);
      [dx, dz] = [dx * c - dz * s, dx * s + dz * c];
    }
    const l = Math.hypot(dx, dz) || 1;
    const r = Math.min(anchor.found ? Math.hypot(anchor.x - camera.position.x, anchor.z - camera.position.z) * 0.6 : 1e9, 130 + 100 * rand());
    const d = Math.max(110, r);
    const x = camera.position.x + (dx / l) * d;
    const z = camera.position.z + (dz / l) * d;
    flock.target.x = x;
    flock.target.z = z;
    flock.target.y = Math.max(world.heightAt(x, z), camera.position.y) + 38 + 30 * rand();
    flock.has = true;
  }

  function updateBirds(dt, t) {
    // A landmark is only dropped when it is out of range; better ones replace it.
    if (anchor.found && (anchor.x - camera.position.x) ** 2 + (anchor.z - camera.position.z) ** 2 > 1800 * 1800) {
      anchor.found = false;
      anchor.score = -Infinity;
    }
    probeAnchor(2);
    const n = world.storm < 0.3 && world.sunDir.y > -0.05 ? budget().birds : 0;
    if (n === 0) {
      // Hidden (storm or night): the next appearance may start anywhere.
      flock.placed = false;
      flock.has = false;
      birdMesh.count = 0;
      return;
    }
    const td = Math.hypot(flock.target.x - camera.position.x, flock.target.z - camera.position.z);
    // A thermal left behind the viewer for a while is replaced by one ahead; the flock glides over.
    viewDir(camFwd);
    const behind = (flock.target.x - camera.position.x) * camFwd.x + (flock.target.z - camera.position.z) * camFwd.z < 0;
    flock.behind = behind ? flock.behind + dt : 0;
    if (!flock.has || td > 420 || td < 60 || flock.behind > 15) {
      chooseThermal();
      flock.behind = 0;
    }
    // A jump is only allowed where nobody can see it: the flock is hidden, or so far away (after a
    // teleport or a long ride) that the birds are under two pixels.
    const fd = Math.hypot(flock.pos.x - camera.position.x, flock.pos.z - camera.position.z);
    if (!flock.placed || fd > 700) {
      flock.pos.x = flock.target.x;
      flock.pos.y = flock.target.y;
      flock.pos.z = flock.target.z;
      flock.placed = true;
    } else {
      glideToward(flock.pos, flock.target, FLOCK_GLIDE * dt);
    }
    birdMesh.count = n;
    for (let i = 0; i < n; i++) {
      const b = birds[i];
      const a = b.phase + b.dir * b.w * t;
      const cx = flock.pos.x + 12 * Math.sin(t * 0.02 + i);
      const cz = flock.pos.z + 12 * Math.cos(t * 0.017 + i);
      const y = flock.pos.y + b.h + 4 * Math.sin(t * 0.07 + i * 2);
      // Forward along the circle, banked into the turn.
      bz.set(-Math.sin(a) * b.dir, 0, Math.cos(a) * b.dir);
      const bank = Math.atan((b.w * b.r) ** 2 / (9.81 * b.r));
      bx.crossVectors(UP, bz).normalize();
      by.copy(UP).multiplyScalar(Math.cos(bank)).addScaledVector(bx, b.dir * Math.sin(bank));
      bx.crossVectors(by, bz).normalize();
      mat4.makeBasis(bx, by, bz).scale(bs.set(b.scale, b.scale, b.scale));
      mat4.setPosition(cx + Math.cos(a) * b.r, y, cz + Math.sin(a) * b.r);
      birdMesh.setMatrixAt(i, mat4);
      // Mostly gliding; a short burst of wingbeats every 10-20 s.
      const ft = (t + b.flapT) % 17;
      const burst = ft < 2.2 ? Math.sin((ft / 2.2) * Math.PI) : 0;
      birdFlap.array[i] = 0.04 + burst * 0.3 * Math.sin(t * 9 + i);
    }
    birdMesh.instanceMatrix.needsUpdate = true;
    birdFlap.needsUpdate = true;
  }

  // --- motes ---------------------------------------------------------------------------
  const moteGeo = new THREE.BufferGeometry();
  {
    const seeds = new Float32Array(MAX_MOTES * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_MOTES * 3), 3));
    moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  }
  const motePx = { value: 400 };
  const moteMat = makeDustMaterial({
    name: 'dust-motes',
    vertexShader: MOTE_VERT,
    fragmentShader: MOTE_FRAG,
    blending: THREE.AdditiveBlending,
    uniforms: { uBox: { value: MOTE_BOX }, uPx: motePx },
  });
  moteMat.fog = false;
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  motes.renderOrder = 13;
  motes.name = 'dust-motes';
  scene.add(motes);
  const viewSize = new THREE.Vector2();

  function applyBudget() {
    const b = budget();
    moteGeo.setDrawRange(0, b.motes);
    motes.visible = b.motes > 0;
    for (let i = b.wisps; i < MAX_WISPS; i++) wisps[i].live = false;
    for (let i = b.streamers; i < MAX_STREAMERS; i++) streamers[i].live = false;
    for (let i = b.devils; i < MAX_DEVILS; i++) devils[i].live = false;
  }
  applyBudget();
  const offQuality = events.on('quality:change', applyBudget);

  // Particle types for the debris these effects shed (the particle system is created later).
  let registered = false;
  function registerParticles() {
    const ps = ctx.systems.particles;
    if (registered || !ps?.register) return;
    registered = true;
    ps.register('spindrift', { count: 3, life: 2.2, size0: 0.6, size1: 2.6, speed: 0.6, up: 0.6, spread: 2.5, inherit: 1, drag: 0.6, gravity: -0.4, windFollow: 0.9, alpha: 0.16, color: [0.78, 0.6, 0.4] });
    ps.register('devilDust', { count: 2, life: 3.5, size0: 1.5, size1: 6, speed: 2.5, up: 1.2, spread: 4, inherit: 1, drag: 0.5, gravity: 0.3, windFollow: 0.7, alpha: 0.22, color: [0.76, 0.58, 0.39] });
  }
  const emitPos = { x: 0, y: 0, z: 0 };
  const emitVel = { x: 0, y: 0, z: 0 };

  if (ctx.debug) {
    /**
     * Spawn a dust devil `distance` metres ahead of the camera.
     * @param {number} [distance=140]
     */
    ctx.debug.dustDevil = (distance = 140) => {
      const yaw = ctx.systems.camera?.yaw ?? ctx.state.player.yaw;
      const p = ctx.state.player.position;
      const free = devils.find((d) => !d.live) || devils[0];
      free.live = false;
      spawnDevil(p.x - Math.sin(yaw) * distance, p.z - Math.cos(yaw) * distance);
    };
  }
  const groundCover = createGroundCover(ctx); // look-props P4: stones, tufts, bushes (Medium+)

  return {
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      frame++;
      groundCover.update(dt, t); // look-props P4
      registerParticles();
      // Storm atmosphere: runs after the sky has set this frame's fog (weather owns it, spec 7.2).
      ctx.systems.world?.weather?.lateUpdate?.(dt, t);
      refreshDustLighting(ctx, t);
      const b = budget();
      const wind = world.wind;
      const ps = ctx.systems.particles;
      const focus = ctx.state.mode === 'title' ? camera.position : ctx.state.player.position;
      wispPlayer.value.copy(ctx.state.mode === 'title' ? camera.position : ctx.state.player.position);
      if (ctx.state.mode === 'title') wispPlayer.value.y += 1e4;

      // Ground drift: a few wisps in gusts from a light breeze, a moving carpet in a storm.
      const activity = Math.max(Math.min(1, Math.max(0, (wind.strength - 0.3) / 0.45)) ** 1.3, world.storm);
      updateWisps(dt, activity);

      // Streamers: probe for crests, age them, fade with wind strength.
      const windy = Math.min(1, Math.max(0, (wind.strength - 0.3) / 0.3));
      if (windy > 0 || world.storm > 0) probeCrests(b.probes);
      let ns = 0;
      for (let i = 0; i < b.streamers; i++) {
        const s = streamers[i];
        if (!s.live) continue;
        s.age += dt;
        const d2 = (s.x - camera.position.x) ** 2 + (s.z - camera.position.z) ** 2;
        if (s.age > s.life || d2 > 260 * 260 || d2 < 5 * 5) {
          s.live = false;
          continue;
        }
        const env = Math.min(1, s.age / 3, (s.life - s.age) / 3);
        const gust = 0.7 + 0.3 * Math.sin(t * 0.9 + s.seed * 0.2);
        const k = ns++;
        aOrigin.array[k * 4] = s.x;
        aOrigin.array[k * 4 + 1] = s.y;
        aOrigin.array[k * 4 + 2] = s.z;
        aOrigin.array[k * 4 + 3] = s.seed;
        aParam.array[k * 4] = s.len * (0.6 + 0.5 * windy + 0.5 * world.storm);
        aParam.array[k * 4 + 1] = s.width;
        aParam.array[k * 4 + 2] = env * gust * Math.max(windy, world.storm);
        aParam.array[k * 4 + 3] = s.drop;
        if (ps && windy > 0.4 && d2 < 120 * 120 && rand() < dt * 0.6) {
          emitPos.x = s.x;
          emitPos.y = s.y + 0.6;
          emitPos.z = s.z;
          emitVel.x = wind.dir.x * 6;
          emitVel.y = 0.3;
          emitVel.z = wind.dir.y * 6;
          ps.emit('spindrift', emitPos, emitVel);
        }
      }
      strGeo.instanceCount = ns;
      if (ns > 0) {
        aOrigin.needsUpdate = true;
        aParam.needsUpdate = true;
      }

      // Dust devils: thermals, strongest in the midday heat, none in storms or at night.
      const heat = Math.min(1, Math.max(0, (world.sunDir.y - 0.25) / 0.45)) * (1 - world.storm);
      let live = 0;
      for (const d of devils) if (d.live) live++;
      if (live < Math.round(b.devils * heat) && rand() < dt * 0.3) spawnDevil();
      if (live) devilAlbedo.value.lerp(devilTint, Math.min(1, dt * 0.3));
      let nd = 0;
      for (let i = 0; i < b.devils; i++) {
        const d = devils[i];
        if (!d.live) continue;
        d.age += dt;
        const d2 = (d.x - focus.x) ** 2 + (d.z - focus.z) ** 2;
        if (d.age > d.life || d2 > 1200 * 1200) {
          d.live = false;
          continue;
        }
        d.vx += (Math.sin(t * 0.21 + d.seed) * 0.8 - d.vx * 0.1) * dt;
        d.vz += (Math.cos(t * 0.17 + d.seed * 1.3) * 0.8 - d.vz * 0.1) * dt;
        d.x += (d.vx + wind.dir.x * 2.5 * wind.strength) * dt;
        d.z += (d.vz + wind.dir.y * 2.5 * wind.strength) * dt;
        d.y += (world.heightAt(d.x, d.z) - d.y) * Math.min(1, dt * 3);
        const env = Math.min(1, d.age / 6, (d.life - d.age) / 6) * Math.max(0.2, 1 - world.storm * 2);
        const k = nd++;
        devilAttr.array[k * 4] = d.x;
        devilAttr.array[k * 4 + 1] = d.y - 0.5;
        devilAttr.array[k * 4 + 2] = d.z;
        devilAttr.array[k * 4 + 3] = d.seed;
        devilShape.array[k * 4] = d.h * (0.5 + 0.5 * env);
        devilShape.array[k * 4 + 1] = d.r;
        devilShape.array[k * 4 + 2] = env;
        devilShape.array[k * 4 + 3] = d.lean;
        for (let j = 0; j < DEBRIS_PER_DEVIL; j++) {
          const o = (k * DEBRIS_PER_DEVIL + j) * 4;
          aDeb.array[o] = d.x;
          aDeb.array[o + 1] = d.y - 0.3;
          aDeb.array[o + 2] = d.z;
          aDeb.array[o + 3] = d.seed;
          aDebS.array[o] = d.r;
          aDebS.array[o + 1] = env;
          aDebS.array[o + 2] = j / DEBRIS_PER_DEVIL;
        }
        d.emit -= dt;
        if (ps && d.emit <= 0 && d2 < 500 * 500) {
          d.emit = 0.35;
          emitPos.x = d.x;
          emitPos.y = d.y + 1;
          emitPos.z = d.z;
          emitVel.x = d.vx;
          emitVel.y = 1;
          emitVel.z = d.vz;
          ps.emit('devilDust', emitPos, emitVel);
        }
      }
      colGeo.instanceCount = nd;
      shadowGeo.instanceCount = nd;
      debGeo.instanceCount = nd * DEBRIS_PER_DEVIL;
      if (nd > 0) {
        devilAttr.needsUpdate = true;
        devilShape.needsUpdate = true;
        aDeb.needsUpdate = true;
        aDebS.needsUpdate = true;
      }

      updateBirds(dt, t);

      ctx.renderer.getSize(viewSize);
      motePx.value = 0.03 * Math.max(1, viewSize.y) * camera.projectionMatrix.elements[5] * 0.5;
    },
    dispose() {
      groundCover.dispose();
      offQuality();
      offTeleport();
      offStart();
      scene.remove(wispMesh, streamerMesh, colMesh, debMesh, shadowMesh, birdMesh, motes);
      wispGeo.dispose();
      wispMat.dispose();
      strGeo.dispose();
      strMat.dispose();
      colGeo.dispose();
      debGeo.dispose();
      shadowGeo.dispose();
      colMat.dispose();
      debMat.dispose();
      shadowMat.dispose();
      birdGeo.dispose();
      birdMat.dispose();
      birdMesh.dispose();
      moteGeo.dispose();
      moteMat.dispose();
    },
  };
}
