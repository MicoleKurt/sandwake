/**
 * The beacon beam as light in dusty air (spec beacon-realism B2), and the lantern glow.
 *
 * Column: a lit cylinder across (not a Gaussian), two dust layers in height
 * (`D(h) = 0.65 e^(-h/60) + 0.35 e^(-h/500)`, fading out over the last 40% with no visible top),
 * an aureole that is widest at the ground (Medium+), path length and a forward lobe from the
 * view angle, distance transmittance that sinks the foot into the horizon haze first, an
 * energy-conserving minimum width (a soft thread far away, never a full-bright ruler), haze
 * strata (Medium+, one noise fetch), and an ignition front with a bright head. Colours are
 * written as display values over the exposure (no tone-mapping include: the HDR target is
 * tone-mapped once in post).
 *
 * The quad spans +-6 r below 250 m and +-1.5 r above (spec T5: additive quads as narrow as their
 * content).
 * @module world/beaconLook/beam
 */
import * as THREE from 'three';
import { NOISE_GLSL } from './stoneMaterial.js';

/** Beam rows (vertex rows along the column). */
export const BEAM_ROWS = 64;
/** Metres the quad reaches below the mouth (hidden in the throat). */
const SINK = 3;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Dust density factor along the column at height `h` (m above the mouth) and normalised
 * position `v` (0..1 of the length): 1 at the mouth, monotonic down, 0 at the top.
 * @param {number} h
 * @param {number} v
 * @returns {number}
 */
export function dustDensity(h, v) {
  const hh = Math.max(0, h);
  return (0.65 * Math.exp(-hh / 60) + 0.35 * Math.exp(-hh / 500)) * (1 - smooth(0.6, 1, v));
}

/**
 * Brightness scale when the drawn width is clamped wider than the true radius (spec T6).
 * @param {number} rTrue true column radius, m
 * @param {number} rDrawn drawn radius, m
 * @param {number} night 0..1
 * @returns {number}
 */
export function minWidthScale(rTrue, rDrawn, night) {
  const floor = 0.3 + 0.15 * clamp01(night);
  if (!(rDrawn > 0)) return 1;
  return Math.min(1, Math.max(floor, rTrue / rDrawn));
}

/**
 * Transmittance of the beam at distance `d` and height `h` (storm 0..1).
 * @returns {number}
 */
export function beamTransmittance(d, h, storm) {
  const dd = Math.max(0, d);
  return Math.exp((-dd / 9000) * (0.4 + 0.6 * Math.exp(-Math.max(0, h) / 250))) * (1 - 0.85 * clamp01(storm));
}

const BEAM_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iParams;   // grow, pulse, width, band
uniform float uTanHalfFov;
uniform float uViewportH;
uniform float uLength;
uniform float uNight;
varying float vNear;
varying float vLat;
varying float vR;
varying float vExt;
varying float vH;
varying float vV;
varying float vDist;
varying float vClamp;
varying vec3 vWPos;
varying vec4 vParams;
void main() {
	vec3 toCam = cameraPosition - iBase;
	toCam.y = 0.0;
	float dist = max( length( toCam ), 1.0 );
	vec3 right = vec3( toCam.z, 0.0, - toCam.x ) / dist;
	float v = position.y;
	float h = v * uLength * iParams.x;
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float rTrue = ( 1.0 + 6.0 * sqrt( max( v, 0.0 ) ) ) * iParams.z;
	// Drawn minimum: 2 px half-width by day (a 1.6 px core), 3.5 px at night so the far beams
	// keep a body with a soft skirt; the finale widens the floor with the beam.
	float r = max( rTrue, mix( 2.0, 3.5, uNight ) * px * max( 1.0, iParams.z * 0.8 ) );
	// Within about 110 m the volumetric column (beamNear.js) takes over (Medium and up; Low
	// keeps the strip, as before).
	#ifdef SW_NEAR
		vNear = smoothstep( 60.0, 110.0, dist );
	#else
		vNear = 1.0;
	#endif
	float ext = mix( 6.0, 1.5, smoothstep( 150.0, 300.0, h ) );
	vLat = position.x * r * ext;
	vR = r;
	vExt = ext;
	vClamp = rTrue / r;
	vec3 wp = iBase + vec3( 0.0, h, 0.0 ) + right * vLat;
	vWPos = wp;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
	vH = h;
	vV = v;
	vDist = dist;
	vParams = iParams;
}
`;

const BEAM_FRAG = /* glsl */ `
uniform float uTime;
uniform float uStorm;
uniform float uNight;
uniform float uExposure;
uniform float uLength;
uniform vec2 uWind;
varying float vNear;
#ifdef SW_STRATA
${NOISE_GLSL}
#endif
varying float vLat;
varying float vR;
varying float vExt;
varying float vH;
varying float vV;
varying float vDist;
varying float vClamp;
varying vec3 vWPos;
varying vec4 vParams;
void main() {
	if ( vParams.x <= 0.0 || vNear <= 0.0 ) discard;
	float h = max( vH, 0.0 );
	float x = abs( vLat ) / vR;
	// Lit cylinder, edge softened over about one pixel; a 1.6 px Gaussian when clamped.
	float pxu = max( fwidth( x ), 1e-4 );
	float cyl = sqrt( clamp( 1.0 - x * x, 0.0, 1.0 ) ) * ( 1.0 - smoothstep( 1.0 - pxu, 1.0 + pxu, x ) );
	cyl = max( cyl, ( 1.0 - smoothstep( 1.0 - pxu, 1.0 + pxu, x ) ) * 0.15 );
	// Clamped: a Gaussian core with a wide low skirt (night wider), never a ruled line.
	float gauss = exp( -0.5 * pow( x / mix( 0.34, 0.3, uNight ), 2.0 ) ) + mix( 0.12, 0.3, uNight ) * exp( -0.5 * pow( x / 0.75, 2.0 ) );
	float clampW = 1.0 - smoothstep( 0.9, 1.0, vClamp );
	float prof = mix( cyl, gauss, clampW );
	// The finale fills the air higher up (the swelling beams reach further before fading).
	float hs = h / ( 1.0 + 0.6 * max( vParams.z - 1.0, 0.0 ) );
	float D = ( 0.65 * exp( -hs / 60.0 ) + 0.35 * exp( -hs / 500.0 ) ) * ( 1.0 - smoothstep( 0.6, 1.0, vV ) );
	vec3 vd = normalize( vWPos - cameraPosition );
	float mu = vd.y;
	float path = 1.0 / max( sqrt( max( 1.0 - mu * mu, 0.0 ) ), 0.3 );
	float lobe = 1.0 + 1.8 * pow( max( mu, 0.0 ), 4.0 );
	float T = exp( - vDist / 9000.0 * ( 0.4 + 0.6 * exp( -h / 250.0 ) ) ) * ( 1.0 - 0.85 * uStorm );
	float energy = clamp( vClamp, mix( 0.30, 0.75, uNight ) * min( max( vParams.z, 1.0 ), 2.0 ), 1.0 );
	float core = prof * D * min( path, 2.4 ) * lobe * T * energy * vNear;
	// By day a far (clamped) thread fades out by about 25 degrees of elevation.
	core *= 1.0 - clampW * ( 1.0 - uNight ) * smoothstep( 0.2, 0.42, mu );
	// Soft foot inside the throat.
	core *= smoothstep( -2.0, 0.5, vH );
	float aur = 0.0;
	#ifdef SW_AUREOLE
	{
		float sig = mix( 3.0, 1.5, smoothstep( 0.0, 200.0, h ) ) * vR;
		float xs = vLat / sig;
		aur = 0.25 * exp( -h / 60.0 ) * ( 1.0 + 3.0 * uStorm ) * exp( -0.5 * xs * xs );
		aur *= ( 1.0 - smoothstep( 0.7, 1.0, abs( vLat ) / ( vR * vExt ) ) ) * T * min( path, 2.0 ) * smoothstep( -3.0, 10.0, vH ) * vNear;
	}
	#endif
	#ifdef SW_STRATA
	{
		float s = swTex( vec3( h / 140.0, uTime * 0.01, 0.37 + uTime * 0.004 ) ).r;
		float m = 0.78 + 0.44 * s;
		#ifdef SW_SCINT
			m *= 1.0 + 0.04 * uNight * smoothstep( 1500.0, 2500.0, vDist ) * sin( uTime * 7.0 + h * 0.05 );
		#endif
		core *= m;
		aur *= m;
	}
	#endif
	// Ignition front: a bright head on the growing column.
	float hFront = uLength * vParams.x;
	float head = 1.0 + ( vParams.y - 1.0 ) * exp( - max( hFront - h, 0.0 ) / 80.0 );
	float band = vParams.w >= 0.0 ? exp( - pow( ( h - vParams.w * 900.0 ) / 55.0, 2.0 ) ) * exp( h / 1100.0 ) * 1.4 : 0.0;
	vec3 cCore = vec3( 0.332, 1.0, 0.791 );   // #9CFFE6
	vec3 cEdge = vec3( 0.05, 0.745, 0.527 );  // #3FE0C0
	vec3 col = mix( cEdge, cCore, prof );
	// By day bias toward green-white so it reads teal-white over a blue sky, not cyan.
	col = mix( col, vec3( 0.86, 1.0, 0.84 ), 0.55 * ( 1.0 - uNight ) );
	// A thin far thread over the night sky: bias to green so sky plus beam stays teal
	// (hue 150-175), not cyan-blue.
	col = mix( col, vec3( 0.1, 1.0, 0.3 ), 0.85 * clampW * uNight );
	float vDisp = mix( 1.1, 2.4, uNight );
	vec3 c = col * ( core * head * ( 1.0 + 2.5 * band ) + aur * cEdge / max( cEdge.g, 0.01 ) ) * vDisp;
	gl_FragColor = vec4( c / max( uExposure, 0.05 ), 1.0 );
}
`;

/** Instanced strip geometry: x in [-1, 1], y = v in [0, 1] (row 0 sinks into the throat). */
export function buildBeamGeometry(length) {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= BEAM_ROWS + 1; j++) {
    const v = j === 0 ? -SINK / length : Math.pow((j - 1) / BEAM_ROWS, 1.8);
    pos.push(-1, v, 0, 1, v, 0);
    if (j <= BEAM_ROWS) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/**
 * @param {{ tier: number, uniforms: Record<string, {value: any}> }} o
 * @returns {THREE.ShaderMaterial}
 */
export function createBeamMaterial(o) {
  const defines = {};
  if (o.tier >= 1) {
    defines.SW_NEAR = '';
    defines.SW_AUREOLE = '';
    defines.SW_STRATA = '';
  }
  if (o.tier >= 2) defines.SW_SCINT = '';
  return new THREE.ShaderMaterial({
    name: 'sandwake-beacon-beam',
    defines,
    uniforms: o.uniforms,
    vertexShader: BEAM_VERT,
    fragmentShader: BEAM_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
}

// Lantern glow: a camera-facing sprite centred in the glass throat, depth-tested and not pushed
// toward the camera, so the bronze fins cut it (spec B2, T8). Minimum size 3 px at night and
// 2 px by day, with the brightness scaled down by the same ratio.
const GLOW_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iParams;   // level (display), -, -, -
uniform float uTanHalfFov;
uniform float uViewportH;
uniform float uNight;
varying vec2 vUv;
varying float vI;
varying float vDist;
varying float vWide;
void main() {
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vec3 toCam = cameraPosition - iBase;
	float dist = max( length( toCam ), 1.0 );
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float base = 2.6;
	float size = max( base, mix( 2.0, 3.0, uNight ) * px );
	vUv = position.xy;
	vI = iParams.x * clamp( base / size, 0.35, 1.0 );
	vWide = 1.0 - clamp( base / size, 0.0, 1.0 );
	vDist = dist;
	vec3 wp = iBase + ( right * position.x + up * position.y ) * size;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
}
`;

const GLOW_FRAG = /* glsl */ `
uniform float uStorm;
uniform float uExposure;
varying vec2 vUv;
varying float vI;
varying float vDist;
varying float vWide;
void main() {
	if ( vI <= 0.0 ) discard;
	float r2 = dot( vUv, vUv );
	if ( r2 >= 1.0 ) discard;
	// Far away (drawn at its pixel minimum) the core spreads to fill those pixels.
	float g = exp( - r2 * mix( 9.0, 3.5, vWide ) ) + 0.12 * exp( - r2 * 2.5 ) * ( 1.0 - smoothstep( 0.6, 1.0, r2 ) );
	vec3 c1 = vec3( 0.05, 0.745, 0.527 );
	vec3 c2 = vec3( 0.75, 1.0, 0.9 );
	float T = exp( - vDist / 9000.0 ) * ( 1.0 - 0.85 * uStorm );
	vec3 col = mix( c1, c2, exp( - r2 * 20.0 ) ) * g * vI * T;
	gl_FragColor = vec4( col / max( uExposure, 0.05 ), 1.0 );
}
`;

export function buildLanternGlowGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** @param {Record<string, {value: any}>} uniforms */
export function createLanternGlowMaterial(uniforms) {
  return new THREE.ShaderMaterial({
    name: 'sandwake-beacon-lantern-glow',
    uniforms,
    vertexShader: GLOW_VERT,
    fragmentShader: GLOW_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
}
