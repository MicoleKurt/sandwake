/**
 * Sky, day cycle, sun / ring-light / sky-bounce lights, cascaded sun shadows and the global
 * height fog with aerial perspective (realism bible sections 1 and 3).
 *
 * - `installAtmosphere()` patches three.js fog chunks once at boot so EVERY material with
 *   `fog: true` gets the same two-layer analytic atmosphere: a ground-hugging dust layer and
 *   thin wavelength-dependent air, integrated exactly along the view ray. Haze builds with
 *   distance (ridges at 1 km keep ~85% contrast at noon, far ranges turn pale and blue) and
 *   with depth below the camera, never as a blanket over the whole frame. In-scatter is the
 *   horizon colour (so the last ridge dissolves into the sky without a seam), warmer towards
 *   the sun, plus a forward-scatter glow around a low sun. It also installs the cascaded
 *   shadow chunks (world/shadows.js). Custom ShaderMaterials get the fog by merging
 *   `UniformsLib.fog` and `fogUniforms()` and including the four fog chunks.
 * - The sky dome uses the same horizon colours: deep blue zenith, pale horizon band, sun
 *   disc (0.53 deg, HDR) with a tight aureole, antisolar pink belt at dawn/dusk, stars, and the
 *   ringed planet drawn behind the atmosphere (it is never darker than the sky around it).
 * - Lights follow Table 1A in physical units: DirectionalLight `sun` (key; the planet's
 *   ring-light at night) and HemisphereLight `hemi` (sky irradiance from above, warm sand
 *   bounce from below). Exposure is a fixed table, written to `renderer.toneMappingExposure`
 *   and applied once in the tone-map pass (fx/post.js).
 * - A 24-minute day (`ctx.world.time.t`, 0.25 = sunrise, 0.5 = noon, max elevation 55 deg).
 * @module world/sky
 */
import * as THREE from 'three';
import { createLightState, evaluateLight, sunDirection, KEY_SWAP_ELEV } from './lightTable.js';
import { createCascadedShadows, installCascadeChunks, ambientInfo } from './shadows.js';
import { SKY_LAYERS_GLSL, createSkyLayers } from './sky/skyLayers.js';
import { createFarRanges } from './sky/farRanges.js';
import { hazeBeta, airColor, HAZE_H } from './sky/atmoLayers.js';

/** Real seconds per in-game day. */
export const DAY_SECONDS = 24 * 60;
/** Day fraction at boot: just after sunrise. */
export const START_TIME = 0.27;

/** Direction to the ringed planet (fixed in the sky, NNW, about 12 deg up). Its ring-light is the night key. */
export const PLANET_DIR = new THREE.Vector3(-0.3, 0.21, -0.93).normalize();
/** Night key direction: the planet's azimuth, 24 deg up (ring-light scattered high in the sky). */
export const RING_LIGHT_DIR = new THREE.Vector3(PLANET_DIR.x, 0, PLANET_DIR.z).normalize().multiplyScalar(Math.cos((24 * Math.PI) / 180)).setY(Math.sin((24 * Math.PI) / 180));

/** Thin air: boot value of the extinction at sea level (green; the light table drives it), scale height. */
const BETA_AIR = 4.2e-5;
const H_AIR = 2500;

// Shared fog uniform values. Plain objects (not Vector4) so three.js shares them by
// reference across every material's cloned uniforms.
const fogParams = { x: 1.2e-4, y: 1 / 300, z: 0, w: 0 }; // dust beta, 1/H dust, fog base height, unused
const fogAir = { x: BETA_AIR, y: 1 / H_AIR, z: 0, w: 0 }; // air beta (green), 1/H air, terrain view distance, unused
const fogSun = { x: 0, y: 1, z: 0, w: 1 }; // sun direction, unused
const fogSunColor = { x: 1, y: 0.8, z: 0.6, w: 0 }; // horizon colour on the sun side
const fogGlow = { x: 0, y: 0, z: 0, w: 0 }; // forward-scatter glow colour around the sun
const fogAirCol = { x: 0.3, y: 0.4, z: 0.6, w: 0 }; // look-terrain T4: air in-scatter colour (bluer than the dust's); w night
// v2-terrain A1: the colour the streamed terrain ends in, shared with the near dune rank of the
// far ranges (rgb its lit sand tone, w its weight at the foot), so land and rank are one colour.
const fogEnd = { x: 0.4, y: 0.3, z: 0.2, w: 0 };

/**
 * Uniforms to merge into a custom fogged ShaderMaterial (together with UniformsLib.fog).
 * @returns {Record<string, {value: any}>}
 */
export function fogUniforms() {
  return {
    swFogParams: { value: fogParams },
    swFogAir: { value: fogAir },
    swFogSun: { value: fogSun },
    swFogSunColor: { value: fogSunColor },
    swFogGlow: { value: fogGlow },
    swFogAirCol: { value: fogAirCol },
    swFogEnd: { value: fogEnd },
  };
}

const FOG_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vSwFogRay;
#endif
`;

const FOG_VERTEX = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vSwFogRay = mvPosition.xyz * mat3( viewMatrix );
#endif
`;

const FOG_PARS_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vSwFogRay;
	uniform vec4 swFogParams;
	uniform vec4 swFogAir;
	uniform vec4 swFogSun;
	uniform vec4 swFogSunColor;
	uniform vec4 swFogGlow;
	uniform vec4 swFogAirCol;
	uniform vec4 swFogEnd;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	// Optical depth of an exponential layer (density beta * exp(-(y - base) / H)) along a ray.
	float swLayerDepth( float beta, float invH, float camH, float dy, float dist ) {
		float k = clamp( dy * invH, -40.0, 40.0 );
		float f = abs( k ) > 1e-3 ? ( 1.0 - exp( - k ) ) / k : 1.0 - 0.5 * k;
		return beta * dist * min( exp( - camH * invH ), 4.0 ) * f;
	}
#endif
`;

const FOG_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	if ( swFogParams.x > 0.0 ) {
		float swFd = length( vSwFogRay );
		vec3 swRd = vSwFogRay / max( swFd, 1e-3 );
		float swCamH = cameraPosition.y - swFogParams.z;
		float swTauD = swLayerDepth( swFogParams.x, swFogParams.y, swCamH, vSwFogRay.y, swFd );
		// look-terrain T4: a 45 m ground haze layer (Medium+; w = 0 skips it) on top of the dust.
		// Its base is the low ground around the camera: a camera below it (deep in a corridor)
		// sees at most the base density, never the dust layer's 4x cap.
		// v2-light: its density varies over a kilometre or so where the ray ends, so basins hold
		// haze and passes are clear: far dunes separate into planes.
		if ( swFogParams.w > 0.0 ) {
			vec2 swHp = cameraPosition.xz + vSwFogRay.xz;
			float swHw = 0.65 + 0.7 * smoothstep( -0.4, 0.6, sin( swHp.x / 900.0 + 1.3 * sin( swHp.y / 1300.0 ) ) * sin( swHp.y / 1100.0 + 0.7 ) );
			swTauD += swHw * swLayerDepth( swFogParams.w, swFogAir.w, max( swCamH, 0.0 ), vSwFogRay.y, swFd );
		}
		float swTauA = swLayerDepth( swFogAir.x, swFogAir.y, swCamH, vSwFogRay.y, swFd );
		vec3 swTd = exp( - swTauD * vec3( 1.0, 1.04, 1.10 ) );
		vec3 swTa = exp( - swTauA * vec3( 0.45, 1.0, 2.2 ) );
		float swMu = dot( swRd, swFogSun.xyz );
		// The dome's horizon colour for this direction (sky.js SKY_FRAG 'hor').
		vec3 swHor = mix( fogColor, swFogSunColor.rgb, pow( clamp( swMu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 ) );
		vec3 swIn = swHor + swFogGlow.rgb * pow( max( swMu, 0.0 ), 24.0 );
		// v2-terrain review 1 (A2 / K2): nothing fogged is brighter than the sky behind it. Toward
		// the sun the dome replaces its colour by the dust glow (at most 1.12 x the sun-side
		// horizon); the fog glow is capped there, so hazed mesas under a low sun are no longer
		// cream cut-outs.
		swIn = min( swIn, max( swHor, swFogSunColor.rgb * 1.05 ) );
		// Two in-scatter colours: the dust's (horizon, sun side, glow) and the air's (bluer), so
		// far shadows turn blue while far lit sand keeps its warmth.
		vec3 swRgb = gl_FragColor.rgb * swTd * swTa + swIn * ( 1.0 - swTd ) + swFogAirCol.rgb * ( 1.0 - swTa ) * swTd;
		// The streamed terrain ends at the view distance: be fully hazed just before it.
		// v2-terrain A1: the fade starts at 0.6 of the view distance (0.5 on Low) and the
		// distance is bent +-6% by a broad world-space wave, so the end of the land is never a
		// straight ruled line.
		if ( swFogAir.z > 0.0 ) {
			vec3 swPw = cameraPosition + vSwFogRay;
			float swEndN = 1.0 + 0.06 * sin( swPw.x / 530.0 + 1.7 * sin( swPw.z / 410.0 ) ) * cos( swPw.z / 610.0 - 0.8 * sin( swPw.x / 370.0 ) );
			float swEnd0 = swFogAir.z < 4000.0 ? 0.5 : 0.6;
			// v2-terrain review 1 (A1): the land ends in the near dune rank's own colour (far
			// ranges layer 4, drawn behind it on every tier), not in the pale horizon: no strip.
			vec3 swRank = mix( swFogEnd.rgb, swHor * 0.6, swFogAirCol.w );
			vec3 swEndCol = mix( swIn, swRank, swFogEnd.w );
			// v2-light: a mesa that stands above the horizon there ends in blue air like the far
			// ranges, not as a grey sand-coloured card (seen on Low, whose view ends sooner).
			swEndCol = mix( swEndCol, mix( swHor, swFogAirCol.rgb, 0.5 ), smoothstep( 0.0, 0.012, swRd.y ) * ( 1.0 - swFogAirCol.w ) * step( swFogParams.x, 1.0e-3 ) );
			swRgb = mix( swRgb, swEndCol, smoothstep( swEnd0, 0.86, swFd / swFogAir.z * swEndN ) );
		}
		gl_FragColor.rgb = swRgb;
	} else {
		#ifdef FOG_EXP2
			float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		#else
			float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		#endif
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	}
#endif
`;

let atmosphereInstalled = false;

/**
 * Patch three.js fog and shadow chunks and built-in material uniforms. Call once before the
 * first render (main.js does). Idempotent.
 */
export function installAtmosphere() {
  if (atmosphereInstalled) return;
  atmosphereInstalled = true;
  THREE.ShaderChunk.fog_pars_vertex = FOG_PARS_VERTEX;
  THREE.ShaderChunk.fog_vertex = FOG_VERTEX;
  THREE.ShaderChunk.fog_pars_fragment = FOG_PARS_FRAGMENT;
  THREE.ShaderChunk.fog_fragment = FOG_FRAGMENT;
  const extra = fogUniforms();
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && lib.uniforms.fogColor) Object.assign(lib.uniforms, extra);
  }
  installCascadeChunks();
}

// ---------------------------------------------------------------------------------------
// Sky dome shader

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDir = wp.xyz - cameraPosition;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SKY_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSunDir;
uniform vec3 uSunRad;      // sun colour * irradiance (0 when below the horizon)
uniform vec3 uZenith;
uniform vec3 uMid;
uniform vec4 uEnd;
uniform vec3 uHorizon;
uniform vec3 uHorizonSun;
uniform vec3 uBeltCol;
uniform float uBelt;
uniform float uNight;
uniform float uTime;
uniform float uStorm;
uniform float uAirTau;
uniform float uMie;
uniform vec3 uPlanet;
uniform vec3 uPlanetX;
uniform vec3 uPlanetY;
uniform vec3 uSpaceSun;   // direction of the sun as seen from the planet (= world sun direction)
varying vec3 vDir;
${SKY_LAYERS_GLSL}

// Value noise for the star band's mottling (review 1: a sine lane drew straight stripes).
float skyVNoise( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = p - i;
	f = f * f * ( 3.0 - 2.0 * f );
	float a = fract( sin( dot( i, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float b = fract( sin( dot( i + vec3( 1.0, 0.0, 0.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float c = fract( sin( dot( i + vec3( 0.0, 1.0, 0.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float d = fract( sin( dot( i + vec3( 1.0, 1.0, 0.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float e = fract( sin( dot( i + vec3( 0.0, 0.0, 1.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float g = fract( sin( dot( i + vec3( 1.0, 0.0, 1.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float h = fract( sin( dot( i + vec3( 0.0, 1.0, 1.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	float k = fract( sin( dot( i + vec3( 1.0, 1.0, 1.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
	return mix( mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y ), mix( mix( e, g, f.x ), mix( h, k, f.x ), f.y ), f.z );
}

vec3 skyHash33( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.xxy + p.yxx ) * p.zyx );
}

void main() {
	vec3 rd = normalize( vDir );
	float y = rd.y;
	float mu = dot( rd, uSunDir );

	// Horizon band, warmer towards the sun; it is also the fog in-scatter colour.
	float sunSide = pow( clamp( mu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 );
	vec3 hor = mix( uHorizon, uHorizonSun, sunSide );
	// v2-terrain K1: gradient by path length through the air, not one mix. The lowest
	// 10 degrees whiten fast and the upper sky stays deep; the molecular phase makes the sky
	// deepest about 90 degrees from the sun; a little purple in the zenith in twilight.
	float yy = max( y, 0.0 );
	float pathM = 1.0 / ( yy + 0.15 * pow( yy + 0.065, 0.6 ) );
	float tv = 1.0 - exp( - mix( 0.11, 0.15, sunSide ) * pathM );
	float sunEl = uSunDir.y;
	vec3 zen = uZenith * ( 1.0 + 0.35 * mu * mu );
	zen *= mix( vec3( 1.0 ), vec3( 0.90, 0.94, 1.0 ), smoothstep( -0.105, -0.04, sunEl ) * ( 1.0 - smoothstep( 0.03, 0.07, sunEl ) ) );
	// v2-light step 4: three colours. A straight mix of deep blue and pale dust passes through
	// grey; the middle colour keeps the sky blue down to the last degrees.
	vec3 sky = mix( mix( zen, uMid, tv ), mix( uMid, hor, tv ), tv );
	sky = mix( sky, uMid, 0.6 * tv * ( 1.0 - tv ) );
	// Antisolar pink belt over the blue-grey earth shadow at dawn and dusk.
	float belt = uBelt * clamp( - mu, 0.0, 1.0 ) * smoothstep( 0.02, 0.07, y ) * ( 1.0 - smoothstep( 0.09, 0.17, y ) );
	sky = mix( sky, uBeltCol, belt * 0.55 );
	// look-terrain T2: pale dust band low on the horizon.
	sky = skyDustBand( sky, rd, hor );

	// Broad forward (Mie) scatter in the dust around the sun. It REPLACES the sky colour
	// instead of being added to it: blue zenith + near-white glow reads lavender, while the
	// dust around a low sun is amber. Colour: the sun-side horizon tinted by the key hue.
	float mup = clamp( mu, 0.0, 1.0 );
	// v2-terrain K2: aureole from three forward lobes (Henyey-Greenstein): g 0.995 the hot
	// degree round the disc (added, HDR), g 0.96 to about 8 degrees and g 0.80 the wide dust
	// glow (these two replace the sky colour, which keeps the glow amber, not lavender).
	float hot = 0.0;
	{
		float sunLum = dot( uSunRad, vec3( 0.2126, 0.7152, 0.0722 ) );
		vec3 keyHue = uSunRad / max( max( uSunRad.r, max( uSunRad.g, uSunRad.b ) ), 1e-5 );
		vec3 mieCol = uHorizonSun * 1.12 * mix( vec3( 1.0 ), keyHue, 0.5 );
		mieCol = mix( mieCol, vec3( dot( mieCol, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.1 );
		float hg1 = 0.009975 / pow( max( 1.990025 - 1.99 * mu, 1e-7 ), 1.5 );
		float hg2 = 0.0784 / pow( max( 1.9216 - 1.92 * mu, 1e-6 ), 1.5 );
		float hg3 = 0.36 / pow( 1.64 - 1.6 * mu, 1.5 );
		hot = 1.2e-5 * hg1;
		float m = clamp( 0.0004 * hg2 + 0.012 * uMie * hg3, 0.0, 0.85 ) * smoothstep( 0.0, 0.05, sunLum );
		sky = mix( sky, mieCol, m );
	}

	// look-terrain T2: thin high cloud (Medium+), in front of the stars and the planet.
	vec4 cloud = skyClouds( rd, hor, uSunDir, uSunRad, uZenith, uMid, mup, uStorm );

	// Celestial bodies sit behind the atmosphere: added, dimmed by the air mass.
	float airMass = 1.0 / ( max( y, 0.0 ) + 0.15 * pow( max( y + 0.02, 0.0 ) + 0.06, 0.6 ) + 0.01 );
	float trans = exp( - uAirTau * airMass ) * ( 1.0 - uStorm );
	vec3 body = vec3( 0.0 );
	float occl = 0.0;

	// Ringed planet: banded sphere lit by the sun, tilted ring with gaps.
	float pz = dot( rd, uPlanet );
	if ( pz > 0.9 ) {
		vec2 q = vec2( dot( rd, uPlanetX ), dot( rd, uPlanetY ) ) / pz;
		const float RQ = 0.072;
		float pr = length( q ) / RQ;
		const float CT = 0.9563;
		const float ST = 0.2924;
		vec2 rq = vec2( q.x * CT + q.y * ST, -q.x * ST + q.y * CT );
		float rr = length( vec2( rq.x, rq.y / 0.26 ) ) / RQ;
		vec3 L = normalize( uSpaceSun );
		if ( pr < 1.0 ) {
			vec3 n = normalize( q.x / RQ * uPlanetX + q.y / RQ * uPlanetY - sqrt( max( 1.0 - pr * pr, 0.0 ) ) * uPlanet );
			float ndl = dot( n, L );
			float lit = smoothstep( -0.06, 0.25, ndl ) * ( 0.55 + 0.45 * max( ndl, 0.0 ) );
			float lat = ( q.y * CT - q.x * ST ) / RQ;
			float bands = 0.5 + 0.5 * sin( lat * 17.0 + sin( lat * 6.0 + q.x * 9.0 ) * 1.4 );
			float fine = 0.5 + 0.5 * sin( lat * 61.0 + bands * 3.0 );
			vec3 alb = mix( vec3( 0.70, 0.60, 0.46 ), vec3( 0.46, 0.50, 0.56 ), bands * 0.75 ) * ( 0.9 + 0.1 * fine );
			vec3 pc = alb * lit * 0.42;
			pc *= 1.0 - 0.3 * pow( pr, 4.0 );
			// faint glow of the ring on the night side
			pc += alb * 0.012;
			float edge = 1.0 - smoothstep( 0.97, 1.0, pr );
			body += pc * edge;
			occl = edge;
		}
		float ring = smoothstep( 1.45, 1.5, rr ) * ( 1.0 - smoothstep( 2.25, 2.33, rr ) );
		// v2-light: ringlets fade before they alias, and by day the planet is a pale moon in the
		// blue, not a line drawing.
		float rfw = fwidth( rr );
		float day = smoothstep( 0.12, 0.3, uSunDir.y );
		ring *= 0.55 + 0.45 * ( 1.0 - 0.5 * day ) * sin( rr * 46.0 ) * ( 1.0 - smoothstep( 0.02, 0.06, rfw ) ) * sin( rr * 13.0 + 1.0 );
		ring *= 1.0 - 0.85 * smoothstep( 1.86, 1.88, rr ) * ( 1.0 - smoothstep( 1.93, 1.95, rr ) );
		bool front = rq.y < 0.0;
		if ( ring > 0.0 && ( front || pr > 1.0 ) ) {
			float ringLit = 0.35 + 0.65 * smoothstep( -0.4, 0.4, dot( L, uPlanetY ) + 0.25 );
			vec3 rc = vec3( 0.80, 0.72, 0.62 ) * 0.36 * ringLit;
			float a = clamp( ring, 0.0, 1.0 ) * 0.7;
			body = mix( body, rc, a );
			occl = max( occl, a );
		}
	}

	// v2-terrain K5: stars on three cell scales (few bright, more medium, many faint), tinted
	// from blue-white to orange, a broad band of denser faint stars with a soft glow and dark
	// lanes on a great circle tilted 55 degrees; only stars low on the horizon twinkle. The star
	// field turns with the time of day about a tilted pole (one rotation from the sun's phase).
	if ( uNight > 0.001 ) {
		const vec3 SKY_POLE = vec3( 0.0, 0.6, -0.8 );
		vec3 e2 = cross( SKY_POLE, vec3( 1.0, 0.0, 0.0 ) );
		float th = atan( dot( uSunDir, e2 ), uSunDir.x );
		float ct = cos( th ), st = sin( th );
		vec3 sr = rd * ct + cross( SKY_POLE, rd ) * st + SKY_POLE * dot( SKY_POLE, rd ) * ( 1.0 - ct );
		vec3 bandN = vec3( 0.0, 0.5736, 0.8192 );
		float bd = dot( sr, bandN );
		float band = exp( - bd * bd / 0.028 );
		// Mottled band: two octaves of value noise (dark rifts where it is low), no stripes.
		float lane = smoothstep( 0.25, 0.75, 0.65 * skyVNoise( sr * 7.0 ) + 0.35 * skyVNoise( sr * 17.0 + 3.1 ) );
		vec3 stars = vec3( 0.0 );
		for ( int k = 0; k < 3; k ++ ) {
			float sc = k == 0 ? 80.0 : k == 1 ? 170.0 : 340.0;
			float pr = k == 0 ? 0.035 : k == 1 ? 0.06 : 0.09 * ( 1.0 + 2.5 * band * lane );
			vec3 sp = sr * sc;
			vec3 cell = floor( sp );
			vec3 h = skyHash33( cell + float( k ) * 17.0 );
			if ( h.x > pr ) continue;
			float sd = length( sp - ( cell + 0.25 + 0.5 * h ) );
			float br = k == 0 ? 1.2 + 1.6 * h.y : k == 1 ? 0.5 + 0.7 * h.y : 0.16 + 0.22 * h.y;
			float ti = h.z * 5.0;
			vec3 tint = ti < 1.0 ? vec3( 0.80, 0.90, 1.15 ) : ti < 2.2 ? vec3( 1.0 ) : ti < 3.4 ? vec3( 1.04, 1.0, 0.90 ) : ti < 4.4 ? vec3( 1.08, 0.95, 0.76 ) : vec3( 1.12, 0.84, 0.62 );
			stars += tint * br * ( 1.0 - smoothstep( 0.0, k == 0 ? 0.2 : 0.16, sd ) );
		}
		float twinkle = mix( 1.0, 0.7 + 0.3 * sin( uTime * 3.1 + dot( rd, vec3( 431.0, 217.0, 389.0 ) ) ), 1.0 - smoothstep( 0.16, 0.27, y ) );
		// Review 2: the band's glow is broader and fainter, and fades round the planet, where a
		// narrow lane through the planet's own scattered glow read as a beam.
		float bandW = exp( - bd * bd / 0.06 );
		vec3 glow = vec3( 0.0055, 0.0063, 0.0087 ) * bandW * ( 0.35 + 0.65 * lane ) * ( 1.0 - 0.85 * exp( - ( 1.0 - dot( rd, uPlanet ) ) / 0.05 ) );
		body += ( stars * 0.6 * twinkle + glow ) * uNight * smoothstep( 0.03, 0.2, y ) * ( 1.0 - occl );
		// Night gradient: a faint paler band low on the horizon and scattered light round the planet.
		sky += uNight * ( vec3( 0.006, 0.008, 0.014 ) * exp( - yy / 0.06 ) + vec3( 0.010, 0.011, 0.014 ) * exp( - ( 1.0 - dot( rd, uPlanet ) ) / 0.022 ) );
	}

	sky += body * trans * ( 1.0 - cloud.w ) * ( 1.0 - 0.3 * smoothstep( 0.12, 0.3, uSunDir.y ) );
	sky = mix( sky, cloud.rgb, cloud.w );

	// v2-terrain K2: sun disc 0.53 degrees with limb darkening; near the horizon flattened
	// to 0.85 vertically and reddened by the dust along its path (orange-red oblate disc).
	{
		vec3 sE = normalize( vec3( uSunDir.z, 0.0, -uSunDir.x ) + vec3( 1e-5, 0.0, 0.0 ) );
		vec3 sN = cross( uSunDir, sE );
		// Review 1: flattened and reddened up to about 8 degrees (0.14), not only under 3.
		float sFlat = mix( 0.85, 1.0, smoothstep( 0.0, 0.14, uSunDir.y ) );
		vec2 dq = vec2( dot( rd, sE ), dot( rd, sN ) / sFlat ) / 0.004625;
		float r2 = dot( dq, dq );
		float aa = 2.0 * fwidth( r2 ) + 0.02;
		float disc = ( 1.0 - smoothstep( 1.0 - aa, 1.0 + aa, r2 ) ) * step( 0.0, mu ) * smoothstep( -0.012, 0.0, y );
		float limb = 1.0 - 0.45 * ( 1.0 - sqrt( max( 1.0 - min( r2, 1.0 ), 0.0 ) ) );
		float mS = 1.0 / ( max( uSunDir.y, 0.0 ) + 0.15 * pow( max( uSunDir.y, 0.0 ) + 0.065, 0.6 ) );
		vec3 redden = exp( - ( 0.05 + 0.07 * uMie ) * mS * vec3( 0.35, 0.75, 1.6 ) );
		redden /= max( redden.r, 1e-4 );
		// A low sun is dimmed by the long dust path, enough that the tone map keeps its hue: an
		// orange disc under ~6 degrees, yellow-white from ~15 (was white at any height).
		float sDim = pow( smoothstep( 0.0, 0.3, uSunDir.y ), 5.0 );
		float sI = mix( 0.5, 40.0, sDim );
		// Review 2: under ~10 degrees a disc ADDED on the bright amber glow only bleached to a
		// pale 8 px dot (red clips first in the ACES tone map). So a low disc REPLACES the sky
		// with a saturated orange (red 1.45x the glow's), and a core one to two disc radii wide
		// leans the glow toward it: an orange sun of 20-30 px. Higher up, added as before.
		vec3 sCol = uSunRad * redden;
		float sLow = 1.0 - smoothstep( 0.1, 0.22, uSunDir.y );
		float core = exp( - max( r2 - 1.0, 0.0 ) * 0.25 ) * ( 1.0 - disc ) * step( 0.0, mu ) * smoothstep( -0.012, 0.0, y );
		float sVis = ( 1.0 - uStorm ) * ( 1.0 - 0.6 * cloud.w );
		vec3 dTarget = vec3( 1.0, 0.42, 0.12 ) * max( sky.r, 1e-4 ) * 1.45;
		sky = mix( sky, dTarget, sLow * sVis * clamp( disc * limb * 1.15 + 0.55 * core, 0.0, 1.0 ) );
		sky += sCol * ( 1.0 - sLow ) * ( sI * sVis * ( disc * limb + 0.25 * core * ( 1.0 - sDim ) ) + hot * mix( 0.15, 1.0, sDim ) * ( 1.0 - 0.7 * uStorm ) * ( 1.0 - 0.5 * cloud.w ) );
	}

	// Below the horizon: the fog colour the terrain fades into (plus the same glow).
	// v2-light: below the horizon the dome is the colour the land ends in, a little darker
	// downward, so a missing tile is hazy ground.
	vec3 below = mix( hor, mix( uEnd.rgb, hor * 0.6, uNight ), uEnd.w ) * ( 1.0 - 0.15 * clamp( - y / 0.17, 0.0, 1.0 ) ) + uSunRad * 0.05 * pow( mup, 24.0 );
	vec3 col = mix( below, sky, smoothstep( -0.02, 0.0, y ) );
	col = mix( col, hor, uStorm * 0.85 );
	gl_FragColor = vec4( max( col, vec3( 0.0 ) ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------------------

const DEG = 180 / Math.PI;

/**
 * Sky, lights and atmosphere system. Owns `ctx.world.time`, `sunDir`, `sunColor`,
 * `fogColor` updates and `ctx.world.atmo` (shared lighting uniforms, see notes).
 * @param {import('../main.js').Ctx} ctx
 */
export function createSkySystem(ctx) {
  const { scene, camera, renderer, world, quality } = ctx;

  const planetX = new THREE.Vector3().crossVectors(PLANET_DIR, new THREE.Vector3(0, 1, 0)).normalize();
  const planetY = new THREE.Vector3().crossVectors(planetX, PLANET_DIR).normalize();

  const uniforms = {
    uSunDir: { value: new THREE.Vector3(1, 0.1, 0) },
    uSunRad: { value: new THREE.Vector3() },
    uZenith: { value: new THREE.Vector3() },
    uMid: { value: new THREE.Vector3() },
    uEnd: { value: fogEnd },
    uHorizon: { value: new THREE.Vector3() },
    uHorizonSun: { value: new THREE.Vector3() },
    uBeltCol: { value: new THREE.Vector3() },
    uBelt: { value: 0 },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uStorm: { value: 0 },
    uAirTau: { value: 0.05 },
    uMie: { value: 1 },
    uPlanet: { value: PLANET_DIR.clone() },
    uPlanetX: { value: planetX },
    uPlanetY: { value: planetY },
    uSpaceSun: { value: new THREE.Vector3(1, 0, 0) },
  };
  const layers = createSkyLayers(ctx);
  Object.assign(uniforms, layers.uniforms);
  const domeMat = new THREE.ShaderMaterial({
    name: 'sandwake-sky',
    defines: { SKY_CLOUD: layers.tier() },
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.name = 'sky-dome';
  scene.add(dome);
  const ranges = createFarRanges(ctx, uniforms);

  // The sun is added before any other light so it and its cascade helpers are the first
  // shadow-casting directional lights (world/shadows.js relies on it).
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.name = 'sun';
  sun.castShadow = true;
  scene.add(sun);
  scene.add(sun.target);

  const cascades = createCascadedShadows(ctx, sun);

  const hemi = new THREE.HemisphereLight(0x8899bb, 0x886644, 1);
  hemi.name = 'sky-ambient';
  scene.add(hemi);

  scene.fog = new THREE.FogExp2(0xccbbaa, 0.0004);

  const onQuality = () => {
    // Keep the old meaning of shadowRange (half size of the area with sun shadows).
    cascades.configure();
    const ct = layers.tier();
    if (domeMat.defines.SKY_CLOUD !== ct) {
      domeMat.defines.SKY_CLOUD = ct;
      domeMat.needsUpdate = true;
    }
  };
  onQuality();
  const offQuality = ctx.events.on('quality:change', onQuality);
  const offTeleport = ctx.events.on('player:teleport', () => {
    cascades.invalidate();
    fogBaseSnap = true;
  });

  const L = createLightState();

  // Shared lighting state for custom shaders (bible 0.8). Uniform objects are shared by
  // identity: merge them into a ShaderMaterial's uniforms and read them every frame.
  const atmo = {
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, // true sun direction (may be below the horizon)
      uKeyDir: { value: new THREE.Vector3(0, 1, 0) }, // direction of the key light actually used (sun or ring-light)
      uSunCol: { value: new THREE.Color(1, 1, 1) }, // key hue (linear, max channel ~1)
      uSunE: { value: 3 }, // key irradiance
      uSkyCol: { value: new THREE.Color(1, 1, 1) },
      uSkyE: { value: 0.75 },
      uBounceCol: { value: new THREE.Color(0.5, 0.4, 0.3) }, // ground bounce irradiance
      uFogHorizon: { value: new THREE.Color() },
      uFogSunSide: { value: new THREE.Color() },
      uBetaDust: { value: 1.2e-4 },
      uHDust: { value: 300 },
      uBetaAir: { value: BETA_AIR },
      uHAir: { value: H_AIR },
      uFogBase: { value: 0 },
      uExposure: { value: 1.2 },
      uShadowStrength: { value: 1 },
      uNight: { value: 0 },
      uStorm: { value: 0 },
    },
  };
  // v2-terrain K4: the cloud tile, drift and cover, for the terrain's cloud shadows.
  atmo.cloud = layers.uniforms;
  world.atmo = atmo;
  const A = atmo.uniforms;

  // Scratch objects: no per-frame allocation.
  const sd = { x: 0, y: 1, z: 0 };
  const lightDir = new THREE.Vector3();
  let shadowFromSun = null;
  const camDir = new THREE.Vector3();
  let fogBase = 0;
  let fogBaseSnap = true;
  let fogSampleTimer = 0;
  let fogTarget = 0;

  /** Low-frequency ground level around the camera (dunes mostly removed). */
  function sampleFogBase() {
    const cx = camera.position.x;
    const cz = camera.position.z;
    let mn = Infinity;
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const h = world.heightAt(cx + Math.cos(a) * 260, cz + Math.sin(a) * 260);
      mn = Math.min(mn, h);
      sum += h;
    }
    const c = world.heightAt(cx, cz);
    mn = Math.min(mn, c);
    return mn * 0.7 + ((sum + c) / 9) * 0.3;
  }

  return {
    sun,
    hemi,
    dome,
    cascades,
    atmo,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const time = world.time;
      if (!time.paused) time.t = (time.t + dt / DAY_SECONDS) % 1;

      // Sun path: rises in the east (+x), culminates in the south (+z), sets in the west.
      sunDirection(time.t, sd);
      world.sunDir.set(sd.x, sd.y, sd.z);
      const elev = Math.asin(Math.max(-1, Math.min(1, sd.y))) * DEG;
      const storm = world.storm;
      const pm = Math.max(0, Math.min(1, 0.5 - sd.x * 2.5));
      evaluateLight(elev, pm, storm, L);

      // Integration (storm nights): the storm air is lit by what lights the land, so on a
      // storm night the dust is nearly as dark as a clear night, not a lit tan wall that the
      // night exposure then lifts (the old sky floored the storm tint at 0.05 at night instead
      // of 0.35). The table's storm sky / fog colours are scaled down with the night.
      if (storm > 0 && L.night > 0) {
        const k = 1 - 0.85 * L.night * Math.min(1, storm * 1.5);
        for (let c = 0; c < 3; c++) {
          L.zenith[c] *= k;
          L.mid[c] *= k;
          L.horizon[c] *= k;
          L.horizonSun[c] *= k;
          L.beltCol[c] *= k;
        }
      }

      // --- Sky and fog colours.
      uniforms.uZenith.value.fromArray(L.zenith);
      uniforms.uMid.value.fromArray(L.mid);
      uniforms.uHorizon.value.fromArray(L.horizon);
      uniforms.uHorizonSun.value.fromArray(L.horizonSun);
      uniforms.uBeltCol.value.fromArray(L.beltCol);
      uniforms.uBelt.value = L.belt;
      world.fogColor.fromArray(L.horizon);
      scene.fog.color.copy(world.fogColor);
      fogSunColor.x = L.horizonSun[0];
      fogSunColor.y = L.horizonSun[1];
      fogSunColor.z = L.horizonSun[2];
      fogSun.x = sd.x;
      fogSun.y = sd.y;
      fogSun.z = sd.z;

      // Sun radiance for the disc / aureole / fog glow (zero once it is below the horizon).
      const sunVis = L.keyIsSun ? Math.max(0, Math.min(1, (elev + 1.0) / 1.5)) : 0;
      const sunE = L.keyIsSun ? L.keyE : 0;
      uniforms.uSunRad.value.set(L.keyCol[0], L.keyCol[1], L.keyCol[2]).multiplyScalar(sunE * sunVis);
      // Forward scatter around the sun: grows with dust and at low sun.
      const glowK = 0.06 * Math.min(2.5, L.betaDust / 1.2e-4) * (1 + 2 * Math.max(0, 1 - Math.abs(elev) / 15)) * (L.keyIsSun ? 1 : 0);
      fogGlow.x = L.keyCol[0] * L.keyE * glowK;
      fogGlow.y = L.keyCol[1] * L.keyE * glowK;
      fogGlow.z = L.keyCol[2] * L.keyE * glowK;

      // Fog density and base height.
      fogSampleTimer -= dt;
      if (fogSampleTimer <= 0 || fogBaseSnap) {
        fogTarget = sampleFogBase();
        fogSampleTimer = 0.25;
      }
      if (fogBaseSnap || Math.abs(fogTarget - fogBase) > 200) fogBase = fogTarget;
      else fogBase += (fogTarget - fogBase) * (1 - Math.exp(-dt / 5));
      fogBaseSnap = false;
      fogParams.x = L.betaDust;
      fogParams.y = 1 / L.hDust;
      fogParams.z = fogBase;
      fogAir.x = L.betaAir;
      A.uBetaAir.value = L.betaAir;
      fogAir.z = quality.viewDistance;
      // look-terrain T4: ground haze (Medium+) and the air's own in-scatter colour.
      fogParams.w = quality.name === 'low' ? 0 : hazeBeta(elev, storm) * (atmo.hazeScale ?? 1);
      fogAir.w = 1 / HAZE_H;
      airColor(L.zenith, L.mid, L.horizon, fogAirCol);
      // Plain fallback for any material that bypasses the patched chunk.
      scene.fog.density = Math.sqrt(L.betaDust);

      uniforms.uSunDir.value.copy(world.sunDir);
      uniforms.uSpaceSun.value.copy(world.sunDir);
      uniforms.uNight.value = L.night;
      uniforms.uTime.value = t % 3600;
      uniforms.uStorm.value = storm;
      uniforms.uMie.value = Math.min(2.5, L.betaDust / 1.5e-4) * (1 + Math.max(0, 1 - Math.abs(elev) / 20));
      uniforms.uAirTau.value = 0.06 + 0.25 * Math.min(2, L.betaDust / 2e-4) * 0.2;

      // --- Key light: the sun by day (direction clamped to +3 deg in the afterglow), the
      // planet's ring-light by night. The source swaps at zero intensity (-9 deg).
      if (L.keyIsSun) {
        const minY = Math.sin(L.keyElevClamp / DEG);
        if (sd.y < minY) {
          const hl = Math.hypot(sd.x, sd.z) || 1;
          const ch = Math.cos(L.keyElevClamp / DEG);
          lightDir.set((sd.x / hl) * ch, minY, (sd.z / hl) * ch);
        } else lightDir.copy(world.sunDir);
      } else {
        lightDir.copy(RING_LIGHT_DIR);
      }
      sun.color.fromArray(L.keyCol);
      sun.intensity = L.keyE;
      world.sunColor.copy(sun.color).multiplyScalar(sun.intensity);

      hemi.color.fromArray(L.skyCol).multiplyScalar(L.skyE);
      hemi.groundColor.fromArray(L.bounce);
      hemi.intensity = 1;
      // v2-light step 3: the glowing side of the sky as a sideways ambient (world/shadows.js).
      const hl = Math.hypot(lightDir.x, lightDir.z) || 1;
      for (let c = 0; c < 3; c++) ambientInfo.horSun['xyz'[c]] = Math.max(0, L.horizonSun[c] - L.horizon[c]) * Math.PI * 0.35;
      ambientInfo.keyH.x = lightDir.x / hl;
      ambientInfo.keyH.z = lightDir.z / hl;
      // Integration (storm nights): the old sky lifted storm exposure by day only. The table
      // already lowers exposure in storms (x(1 - 0.15 storm)) and never raises it at night,
      // which keeps that behaviour; the storm ambient is darkened at night like the fog.
      if (storm > 0 && L.night > 0) hemi.color.multiplyScalar(1 - 0.5 * L.night * Math.min(1, storm * 1.5));
      renderer.toneMappingExposure = L.exposure;

      // --- Shared uniforms.
      A.uSunDir.value.copy(world.sunDir);
      A.uKeyDir.value.copy(lightDir);
      A.uSunCol.value.fromArray(L.keyCol);
      A.uSunE.value = L.keyE;
      A.uSkyCol.value.fromArray(L.skyCol);
      A.uSkyE.value = L.skyE;
      A.uBounceCol.value.fromArray(L.bounce);
      A.uFogHorizon.value.fromArray(L.horizon);
      A.uFogSunSide.value.fromArray(L.horizonSun);
      A.uBetaDust.value = L.betaDust;
      A.uHDust.value = L.hDust;
      A.uFogBase.value = fogBase;
      A.uExposure.value = L.exposure;
      A.uShadowStrength.value = L.shadowStrength;
      A.uNight.value = L.night;
      A.uStorm.value = storm;

      // --- Cascaded shadows around the camera.
      cascades.setStrength(L.shadowStrength);
      // The cascades follow the continuous key direction (no quantised hops: at golden hour a
      // 0.17 deg step moved every shadow at once, visibly). Only a source swap (sun <->
      // ring-light) forces all cascades to re-render in the same frame.
      const fromSun = L.keyIsSun || elev > KEY_SWAP_ELEV;
      const swapped = shadowFromSun !== fromSun;
      shadowFromSun = fromSun;
      camera.getWorldDirection(camDir);
      cascades.update(lightDir, camera.position, camDir, world.heightAt, swapped);

      dome.position.copy(camera.position);
      dome.scale.setScalar(camera.far * 0.9);
      // look-terrain T2: far ranges and sky layers.
      layers.update(dt, time.t, L.betaDust, world.wind ? world.wind.dir : { x: 1, y: 0 }, world.wind ? world.wind.strength : 0.4);
      ranges.update(camera, L, Math.max(0, Math.min(1, (elev + 1) / 6)), elev);
      fogEnd.x = ranges.end.x;
      fogEnd.y = ranges.end.y;
      fogEnd.z = ranges.end.z;
      fogEnd.w = ranges.end.w;
      fogAirCol.w = L.night;
    },
    dispose() {
      offQuality();
      offTeleport();
      cascades.dispose();
      ranges.dispose();
      layers.dispose();
      scene.remove(dome, sun, sun.target, hemi);
      dome.geometry.dispose();
      domeMat.dispose();
      sun.dispose();
      if (world.atmo === atmo) delete world.atmo;
    },
  };
}
