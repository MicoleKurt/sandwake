/**
 * Terrain material: MeshStandardMaterial extended through onBeforeCompile (PLAN section 4,
 * realism bible section 2).
 *
 * Per-vertex inputs (written by terrain.worker.js):
 *   aSurf = (rock, salt, red sand, dark basalt)   0..1
 *   aMisc = (crest, wet zone, n170, n900)         0..1 (n = broad tone noises, 0.5 mean)
 * Per-tile input: `uTileDetail`, a (2n+1)^2 RGBA16F texture with the TRUE heightfield slope
 * (RG), rock exposure (B) and convexity (A) at twice the vertex density, addressed with
 * `uTileRect` (x: uv per local metre, y: uv offset). The macro normal comes from it, so
 * shading never shows the triangulation and crests are one texel sharp. Every terrain tile
 * gets its own material instance from `createTileMaterial()`; all instances share one
 * program and every other uniform object by reference.
 *
 * Shading (bible 2.2-2.7): footprint-faded ripples at 11 cm / 46 cm plus a 6 m dune skin in
 * the prevailing-wind frame, absent on slip faces, parallax through the 46 cm layer (High;
 * one step on Medium) and sun self-shadowing in the ripple troughs at low sun, whose mean
 * darkening persists where the ripples are too small to draw; a grain layer (micro normal
 * and speckle) near the camera; grain sorting and cavity on the ripples; wind streaks to
 * ~200 m; Oren-Nayar backscatter; a narrow warm terminator wrap; two glitter layers; region
 * tones; interdune and crest tone from the convexity; fresh slip faces with avalanche
 * tongues; streamers off crests in wind; wet swash line and damp band at the oasis shore;
 * pebbles near the camera; rock pavement with jointed slabs, parallax occlusion and
 * self-shadow; cliffs with 3D-warped strata, ledges, overhang shadow and fluting; salt
 * polygons with antialiased cracks, rims and blisters. The sun term is multiplied by the far
 * terrain self-shadow (terrainShadow.js).
 *
 * Texture budget (bible 9; Medium): detail + macro + 2 ripple + 2 trough taps (lit, low sun)
 * + grain (near) + terrain shadow (1 inside the near map) on sand; the broad 170 m / 900 m
 * noises are vertex data.
 *
 * `uWakePoints` (16 x vec4: x, z, radius, strength) bulge the sand upward by `strength`
 * metres in a Gaussian of the given radius and darken the disturbed sand. Zero = unused.
 * The worm coder drives them through `ctx.systems.world.terrain.material.uniforms`.
 * @module world/sandMaterial
 */
import * as THREE from 'three';
import { PREVAILING_WIND, WATER_LEVEL } from './heightfield.js';
import {
  RIPPLE_TILE_M,
  RIPPLE_CRESTS,
  RIPPLE_SLOPE_MAX,
  ROCK_TILE_M,
  ROCK_SLOPE_MAX,
  ROCK_H_MIN,
  ROCKJ_TILE_M,
  ROCK_H_RANGE,
  MACRO_TILE_M,
  MACRO_SLOPE_MAX,
  SALT_TILE_M,
  STRATA_REPEAT_M,
} from './textures.js';
import { TERRAIN_SHADOW_GLSL, terrainShadowStubUniforms } from './terrainShadow.js';

/** Number of wake points accepted by the shader. */
export const WAKE_POINT_COUNT = 16;

/** Quality name -> shader tier (SW_Q define). */
export const QUALITY_TIER = { low: 0, medium: 1, high: 2, ultra: 3 };

const f = (v) => (Number.isInteger(v) ? `${v}.0` : `${v}`);
const RIPPLE_LAMBDA = RIPPLE_TILE_M / RIPPLE_CRESTS;
const RIPPLE_HMAX = (RIPPLE_LAMBDA / 14) * 1.3;
/** Second ripple layer: scale (46 cm), slope / height gain relative to the 11 cm layer. */
const R2_SCALE = 4.108;
const R2_GAIN = 0.4;
/** Dune-skin slope gain (baked slopes peak near 0.13, so ~0.15 at the steepest). */
const SKIN_GAIN = 1.15;

const VERT_PARS = /* glsl */ `
attribute vec4 aSurf;
attribute vec4 aMisc;
uniform vec4 uWakePoints[${WAKE_POINT_COUNT}];
uniform vec4 uTileRect;
varying vec3 vSwWorld;
varying vec4 vSwSurf;
varying vec4 vSwMisc;
varying float vSwWake;
varying vec2 vSwWakeGrad;
varying vec2 vSwTileUv;
`;

const VERT_NORMAL = /* glsl */ `
vec3 swWorld0 = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
float swWake = 0.0;
vec2 swWakeGrad = vec2( 0.0 );
for ( int i = 0; i < ${WAKE_POINT_COUNT}; i ++ ) {
	vec4 wp = uWakePoints[ i ];
	if ( wp.z > 0.0 ) {
		vec2 d = swWorld0.xz - wp.xy;
		float inv = 1.0 / ( wp.z * wp.z );
		float g = exp( -2.0 * dot( d, d ) * inv ) * wp.w;
		swWake += g;
		swWakeGrad += g * ( -4.0 * inv ) * d;
	}
}
objectNormal = normalize( objectNormal + vec3( -swWakeGrad.x, 0.0, -swWakeGrad.y ) );
`;

const DEPTH_WAKE = /* glsl */ `
{
	vec3 swWorldD = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
	float swWakeD = 0.0;
	for ( int i = 0; i < ${WAKE_POINT_COUNT}; i ++ ) {
		vec4 wp = uWakePoints[ i ];
		if ( wp.z > 0.0 ) {
			vec2 d = swWorldD.xz - wp.xy;
			swWakeD += exp( -2.0 * dot( d, d ) / ( wp.z * wp.z ) ) * wp.w;
		}
	}
	transformed.y += swWakeD;
}
`;

const VERT_BEGIN = /* glsl */ `
transformed.y += swWake;
vSwWorld = swWorld0 + vec3( 0.0, swWake, 0.0 );
vSwSurf = aSurf;
vSwMisc = aMisc;
vSwWake = clamp( abs( swWake ) * 0.5, 0.0, 1.0 );
vSwWakeGrad = swWakeGrad;
vSwTileUv = position.xz * uTileRect.x + uTileRect.y;
`;

/** Linear-RGB vec3 literal from an sRGB hex. */
function lin(hex) {
  const c = new THREE.Color(hex);
  return `vec3( ${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)} )`;
}

const FRAG_PARS = /* glsl */ `
uniform sampler2D uRipple;
uniform sampler2D uGrain;
uniform sampler2D uMacro;
uniform sampler2D uRock;
uniform sampler2D uRockJ;
uniform sampler2D uSalt;
uniform sampler2D uStrata;
uniform sampler2D uTileDetail;
uniform vec2 uWindDir;
uniform vec4 uWind;
uniform vec3 uSunDirW;
uniform float uRippleAmount;
uniform float uSwDebug;
uniform float uSandComp;
varying vec3 vSwWorld;
varying vec4 vSwSurf;
varying vec4 vSwMisc;
varying float vSwWake;
varying vec2 vSwWakeGrad;
varying vec2 vSwTileUv;
${TERRAIN_SHADOW_GLSL}

vec3 swHash32( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
	p3 += dot( p3, p3.yxz + 33.33 );
	return fract( ( p3.xxy + p3.yzz ) * p3.zyx );
}
float swHash13( vec3 p ) {
	p = fract( p * 0.1031 );
	p += dot( p, p.zyx + 31.32 );
	return fract( ( p.x + p.y ) * p.z );
}
// Trilinear value noise in [-1, 1] (cliff bed warp: horizontal beds must bend in 3D).
float swVNoise3( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = p - i;
	f = f * f * ( 3.0 - 2.0 * f );
	float a = mix( mix( swHash13( i ), swHash13( i + vec3( 1, 0, 0 ) ), f.x ), mix( swHash13( i + vec3( 0, 1, 0 ) ), swHash13( i + vec3( 1, 1, 0 ) ), f.x ), f.y );
	float b = mix( mix( swHash13( i + vec3( 0, 0, 1 ) ), swHash13( i + vec3( 1, 0, 1 ) ), f.x ), mix( swHash13( i + vec3( 0, 1, 1 ) ), swHash13( i + vec3( 1, 1, 1 ) ), f.x ), f.y );
	return mix( a, b, f.z ) * 2.0 - 1.0;
}
// 1D value noise in [-1, 1].
float swVNoise1( float x ) {
	float i = floor( x );
	float f = x - i;
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( fract( sin( i * 127.1 ) * 43758.5453 ), fract( sin( ( i + 1.0 ) * 127.1 ) * 43758.5453 ), f ) * 2.0 - 1.0;
}
// Bible 2.2: a layer of wavelength lambda is gone before Nyquist.
float swLayerFade( float fp, float lambda ) {
	return 1.0 - smoothstep( 0.25, 0.6, fp / lambda );
}
vec2 swRot( vec2 v, float a ) {
	float c = cos( a ), s = sin( a );
	return vec2( c * v.x - s * v.y, s * v.x + c * v.y );
}
// Bible 2.5: world-space hashed grain facets, stable (no swimming), footprint-faded.
float swGlitter( vec3 wp, vec3 N, vec3 H, float cell, float fp, float density ) {
	vec2 g = wp.xz / cell;
	vec2 id = floor( g );
	vec2 fr = fract( g ) - 0.5;
	vec3 r = swHash32( id );
	if ( r.z > density ) return 0.0;
	vec3 fn = normalize( N + ( r - 0.5 ) * 1.3 );
	float lobe = pow( max( dot( fn, H ), 0.0 ), 600.0 );
	float grain = 1.0 - smoothstep( 0.15, 0.45, length( fr + ( r.xy - 0.5 ) * 0.5 ) );
	return lobe * grain * ( 1.0 - smoothstep( 0.4, 0.8, fp / cell ) );
}
vec2 swR2Uv( vec2 q ) {
	return swRot( q, 0.16 ) / ${f(RIPPLE_TILE_M * R2_SCALE)} + 0.37;
}
`;

// Replaces <map_fragment>: albedo, roughness, the world-space normal and the sun factor.
// Texture budget per sand pixel (Medium): detail, macro, two ripple layers, two trough taps
// (lit, low sun only), grain (near only), slip tongues (slip faces only), terrain shadow
// (one fetch inside the near map). Everything else is ALU or vertex data.
const FRAG_ALBEDO = /* glsl */ `
vec3 swP = vSwWorld;
vec3 swV = normalize( cameraPosition - swP );
float swDist = length( cameraPosition - swP );
// Screen-space derivatives taken outside any branch, so textureGrad() inside branches
// filters correctly.
vec3 swDPx = dFdx( swP );
vec3 swDPy = dFdy( swP );
float swFpMax = max( length( swDPx ), length( swDPy ) );
float swFp = sqrt( length( swDPx ) * length( swDPy ) ); // geometric footprint (aniso filtering)

// Macro surface from the true heightfield (tile detail texture) plus the wake bulge.
vec4 swDet = texture2D( uTileDetail, vSwTileUv );
vec2 swMs = swDet.rg + vSwWakeGrad;
vec3 swN0 = normalize( vec3( -swMs.x, 1.0, -swMs.y ) );
// Steep faces: a detail texel spans tens of metres of height there and its bilinear
// interpolation smears into blocks; lean on the interpolated vertex normal instead.
vec3 swVN = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
float swSteep = 1.0 - smoothstep( 0.55, 0.75, min( swN0.y, swVN.y ) );
swN0 = normalize( mix( swN0, swVN, swSteep ) );

// Wind frame: x along the prevailing wind (downwind), y along the crests.
vec2 swW = uWindDir;
vec2 swWp = vec2( -swW.y, swW.x );
vec2 swWc = vec2( dot( swP.xz, swW ), dot( swP.xz, swWp ) );
vec2 swRdx = vec2( dot( swDPx.xz, swW ), dot( swDPx.xz, swWp ) );
vec2 swRdy = vec2( dot( swDPy.xz, swW ), dot( swDPy.xz, swWp ) );

// One macro fetch (wind frame): RG dune-skin slope (also the ripple warp), B 40 m noise,
// A wind streaks. 170 m and 900 m tone noises come from the vertices.
vec4 swMac = texture2D( uMacro, swWc / ${f(MACRO_TILE_M)} );
float swN40 = swMac.b * 2.0 - 1.0;
float swN170 = vSwMisc.z * 2.0 - 1.0;
float swN900 = vSwMisc.w * 2.0 - 1.0;
float swStreakA = swMac.a - 0.5;

// Masks. Smooth slope for masks: blend detail and vertex normals and dither with world
// noise, so rock / sand edges never trace the texel or triangle lattice.
// Rocky or steep ground: masks follow a 4-tap blurred slope (wider than a texel), so
// neither the texel grid nor the triangles show in rock / sand edges.
float swNyM = swN0.y;
float swNyB = swN0.y; // blurred slope only (no per-pixel normal)
if ( swDet.b > 0.06 || swN0.y < 0.8 ) {
	vec2 swTx = 0.9 / vec2( textureSize( uTileDetail, 0 ) );
	vec2 swSb = ( texture2D( uTileDetail, vSwTileUv + vec2( swTx.x, swTx.y ) ).rg + texture2D( uTileDetail, vSwTileUv + vec2( -swTx.x, swTx.y ) ).rg
		+ texture2D( uTileDetail, vSwTileUv + vec2( swTx.x, -swTx.y ) ).rg + texture2D( uTileDetail, vSwTileUv - swTx ).rg ) * 0.25;
	swNyB = 1.0 / sqrt( 1.0 + dot( swSb, swSb ) );
	swNyM = mix( swNyB, swN0.y, 0.3 );
}
swNyM += 0.05 * swN40;
// Slip faces sit at N.y ~0.84; only faces clearly steeper than repose are rock regardless.
float swRockSteep = smoothstep( 0.74, 0.6, swNyM );
float swRockRaw = mix( clamp( swDet.b, 0.0, 1.0 ), swRockSteep, 1.0 - smoothstep( 0.62, 0.74, swNyM ) );
float swRock = smoothstep( 0.32, 0.62, swRockRaw + 0.06 * swN40 );
float swSalt = clamp( vSwSurf.y, 0.0, 1.0 ) * ( 1.0 - swRock );
float swRed = clamp( vSwSurf.z, 0.0, 1.0 );
float swDark = clamp( vSwSurf.w, 0.0, 1.0 );
float swCrest = smoothstep( 0.06, 0.45, swDet.a ) * ( 1.0 - swSteep );
float swConcave = smoothstep( -0.03, -0.25, swDet.a ) * ( 1.0 - swSteep );
vec3 swL = normalize( uSunDirW );
float swSunUp = smoothstep( -0.02, 0.05, swL.y );

// Oasis shore: crisp swash line and a damp ramp, drawn from the fragment height.
float swWet = 0.0;
float swDamp = 0.0;
if ( vSwMisc.y > 0.002 ) {
	float swHa = swP.y - ${f(WATER_LEVEL)};
	float swSwash = 0.09 + 0.04 * swN40 + 0.025 * swStreakA;
	float swAw = max( fwidth( swHa ), 0.004 );
	float swNear = smoothstep( 0.0, 0.06, vSwMisc.y );
	swWet = ( 1.0 - smoothstep( swSwash - swAw, swSwash + swAw, swHa ) ) * swNear;
	swDamp = ( 1.0 - smoothstep( swSwash, swSwash + 0.3, swHa ) ) * swNear * ( 1.0 - swWet );
}

// Terrain shadow first: unlit pixels skip the trough march, pebble shadow and glitter.
float swTs = sandwakeTerrainShadow( swP );
float swNdl0 = dot( swN0, swL );
bool swLit = swTs * swSunUp > 0.01 && swNdl0 > -0.05;

// Slip faces: lee slopes near the angle of repose carry no ripples.
float swLee = smoothstep( -0.1, 0.4, dot( normalize( swN0.xz + 1e-5 ), swW ) );
float swSlip = ( 1.0 - smoothstep( 0.87, 0.93, swN0.y ) ) * swLee * ( 1.0 - swRock ) * ( 1.0 - swSteep );
float swRip = ( 1.0 - swSlip ) * ( 1.0 - swRock ) * ( 1.0 - swSalt ) * ( 1.0 - max( swWet, swDamp * 0.7 ) ) * ( 1.0 - 0.5 * swCrest ) * uRippleAmount;

// Ripples (bible 2.3): domain-warped wind frame, two incommensurate scales, footprint fade.
float swF1 = swLayerFade( swFp, ${f(RIPPLE_LAMBDA)} );
// The 46 cm layer fades over a long range so it never ends in a visible line.
float swF2 = 1.0 - smoothstep( 0.25, 0.9, swFp / ${f(RIPPLE_LAMBDA * R2_SCALE)} );
vec2 swR1dx = swRdx / ${f(RIPPLE_TILE_M)};
vec2 swR1dy = swRdy / ${f(RIPPLE_TILE_M)};
vec2 swR2dx = swRot( swRdx, 0.16 ) / ${f(RIPPLE_TILE_M * R2_SCALE)};
vec2 swR2dy = swRot( swRdy, 0.16 ) / ${f(RIPPLE_TILE_M * R2_SCALE)};
vec2 swR1uv = vec2( 0.0 ), swR2uv = vec2( 0.0 );
vec4 swR1 = vec4( 0.5 ), swR2 = vec4( 0.5 );
// Dune-skin slope in the wind frame (3-6 m undulations, Medium and up).
vec2 swSkin = ( swMac.rg - 0.5 ) * ${f(2 * MACRO_SLOPE_MAX)};
float swGrainF = 0.0;
vec2 swGrSl = vec2( 0.0 );
float swSpk = 0.0;
// Bare rock never reads the sand maps.
if ( swRock < 0.995 ) {
	vec2 swRuv = swWc + ( swMac.rg - 0.5 ) * 0.6;
#if SW_Q >= 2
	// Parallax (High+): 3-step linear search through the 46 cm layer's height along the
	// view ray, then both layers are read at the hit (offsets up to ~15 cm at grazing view).
	if ( swF2 * swRip > 0.02 ) {
		vec3 swVt = swV - swN0 * dot( swV, swN0 );
		vec2 swVw = vec2( dot( swVt.xz, swW ), dot( swVt.xz, swWp ) ) / max( dot( swV, swN0 ), 0.12 );
		const float swH2 = ${f(RIPPLE_HMAX * R2_SCALE * R2_GAIN)};
		vec2 swTop = swRuv + swVw * ( 0.5 * swH2 );
		float swDHit = swH2;
		float swDPrev = 0.0;
		float swGPrev = swH2 * 0.5;
		for ( int k = 1; k <= 3; k ++ ) {
			float dd = swH2 * float( k ) / 3.0;
			float hh = textureGrad( uRipple, swR2Uv( swTop - swVw * dd ), swR2dx, swR2dy ).b * swH2;
			float gap = ( swH2 - dd ) - hh; // ray above the surface while > 0
			if ( gap <= 0.0 ) {
				swDHit = mix( swDPrev, dd, swGPrev / max( swGPrev - gap, 1e-5 ) );
				break;
			}
			swDPrev = dd;
			swGPrev = gap;
		}
		swRuv = mix( swRuv, swTop - swVw * swDHit, clamp( swF2 * swRip * 1.5, 0.0, 1.0 ) );
	}
#endif
	swR2uv = swR2Uv( swRuv );
#if SW_Q >= 1
	// Layers are only read where they are still visible (most of the frame is beyond them).
	if ( swF2 > 0.01 ) swR2 = textureGrad( uRipple, swR2uv, swR2dx, swR2dy );
#endif
#if SW_Q == 1
	{
		// Medium: one parallax step for the fine layer from the 46 cm layer's height.
		vec3 swVt = swV - swN0 * dot( swV, swN0 );
		vec2 swVw = vec2( dot( swVt.xz, swW ), dot( swVt.xz, swWp ) ) / max( dot( swV, swN0 ), 0.12 );
		swRuv += swVw * ( swR2.b - 0.5 ) * ${f(RIPPLE_HMAX * R2_SCALE * R2_GAIN)} * swF2 * swRip;
	}
#endif
	swR1uv = swRuv / ${f(RIPPLE_TILE_M)};
	if ( swF1 > 0.01 ) swR1 = textureGrad( uRipple, swR1uv, swR1dx, swR1dy );
	// Grain layer near the camera: micro normal and speckle (bible 2.5).
	swGrainF = swLayerFade( swFp, 0.012 );
	if ( swGrainF > 0.01 ) {
		vec4 swG = textureGrad( uGrain, swP.xz / 0.8, swDPx.xz / 0.8, swDPy.xz / 0.8 );
		swGrSl = ( swG.rg - 0.5 ) * 0.9 * swGrainF;
		swSpk = ( swG.a - 0.5 ) * 1.4 * swGrainF;
#if SW_Q >= 2
		float swGf2 = swLayerFade( swFp, 0.003 );
		if ( swGf2 > 0.01 ) {
			vec4 swG2 = textureGrad( uGrain, swP.xz / 0.15 + 0.5, swDPx.xz / 0.15, swDPy.xz / 0.15 );
			swGrSl += ( swG2.rg - 0.5 ) * 0.45 * swGf2;
			swSpk += ( swG2.a - 0.5 ) * 0.8 * swGf2;
		}
#endif
	}
}
vec2 swSl = ( swR1.xy - 0.5 ) * ${f(2 * RIPPLE_SLOPE_MAX)} * swF1;
float swLost = ( 1.0 - swF1 );
#if SW_Q >= 1
swSl += swRot( ( swR2.xy - 0.5 ) * ${f(2 * RIPPLE_SLOPE_MAX)}, -0.16 ) * ${f(R2_GAIN)} * swF2;
swLost += ${f(R2_GAIN)} * ( 1.0 - swF2 );
swSl += swSkin * ${f(SKIN_GAIN)} * ( 1.0 - 0.7 * swSlip ) * ( 1.0 - swSalt );
#endif
swSl *= swRip;
vec2 swSlope = swMs + swSl.x * swW + swSl.y * swWp + swGrSl * ( 1.0 - swRock );

// Ripple self-shadow: march the ripple height toward the sun (normal maps cannot cast).
// Where the ripples have faded, their mean trough shadow stays, so there is no detail line.
float swTrough = 1.0;
float swLowSun = 0.0;
#if SW_Q >= 1
{
	vec3 swLt = swL - swN0 * dot( swL, swN0 );
	float swLtl = length( swLt );
	float swTanL = dot( swL, swN0 ) / max( swLtl, 1e-4 );
	swLowSun = swRip * swSunUp * ( 1.0 - smoothstep( 0.35, 0.9, swTanL ) );
	float swAmt = swF1 * swLowSun;
	vec2 swLd = vec2( dot( swLt.xz, swW ), dot( swLt.xz, swWp ) ) / max( swLtl, 1e-4 );
	if ( swAmt > 0.01 && swLit ) {
		float swH0 = swR1.b * ${f(RIPPLE_HMAX)};
		float swOcc = 0.0;
#if SW_Q >= 2
		for ( int k = 1; k <= 3; k ++ ) {
			float sd = 0.02 * float( k * k );
#else
		for ( int k = 1; k <= 2; k ++ ) {
			float sd = 0.025 * float( k * k );
#endif
			float hh = textureGrad( uRipple, swR1uv + swLd * sd / ${f(RIPPLE_TILE_M)}, swR1dx, swR1dy ).b * ${f(RIPPLE_HMAX)};
			swOcc = max( swOcc, ( hh - swH0 - sd * swTanL ) / 0.0012 );
		}
		swTrough = 1.0 - 0.9 * smoothstep( 0.0, 1.0, swOcc ) * swAmt;
	}
#if SW_Q >= 2
	float swAmt2 = swF2 * swLowSun * 0.3;
	if ( swAmt2 > 0.01 && swLit ) {
		vec2 swLd2 = swRot( swLd, 0.16 );
		float swH02 = swR2.b;
		float swOcc2 = 0.0;
		for ( int k = 1; k <= 2; k ++ ) {
			float sd = 0.1 * float( k * k );
			float hh = textureGrad( uRipple, swR2uv + swLd2 * sd / ${f(RIPPLE_TILE_M * R2_SCALE)}, swR2dx, swR2dy ).b;
			swOcc2 = max( swOcc2, ( ( hh - swH02 ) * ${f(RIPPLE_HMAX * R2_SCALE * R2_GAIN)} - sd * swTanL ) / ${f(RIPPLE_HMAX * R2_SCALE * R2_GAIN * 0.15)} );
		}
		swTrough *= 1.0 - smoothstep( 0.0, 1.0, swOcc2 ) * swAmt2;
	}
#endif
	// Mean darkening of ripple fields too small to resolve (keeps the far tone continuous).
	swTrough *= 1.0 - swLowSun * ( 0.22 * ( 1.0 - swF1 ) * 0.6 + 0.12 * ( 1.0 - swF2 ) );
}
#endif

// Pebbles near the camera: one hashed cell, elliptical stones with an attached contact
// shadow and a cast shadow along the sun.
float swPeb = 0.0;
float swPebAO = 1.0;
vec2 swPebSlope = vec2( 0.0 );
float swPebR = 0.0;
float swPebShadow = 0.0;
#if SW_Q >= 1
{
	float swPf = swLayerFade( swFp, 0.025 );
	if ( swPf > 0.0 ) {
		float cell = 0.4;
		vec2 g = swP.xz / cell;
		vec2 id = floor( g );
		vec2 fr = fract( g );
		vec3 r = swHash32( id + 71.3 );
		float density = 0.012 + 0.45 * smoothstep( 0.18, 0.45, swRockRaw ) * ( 1.0 - swRock ) + 0.2 * swDark + 0.1 * swRock;
		density *= ( 1.0 - swSlip ) * ( 1.0 - swSalt ) * ( 1.0 - swWet );
		if ( r.z < density ) {
			// Stones stay well inside their cell (ring, AO and shadow never cut at the edge).
			vec2 c = 0.3 + 0.4 * r.xy;
			float rad = ( 0.01 + 0.032 * fract( r.z * 17.0 ) * fract( r.x * 7.0 ) ) / cell;
			float swMargin = min( min( c.x, 1.0 - c.x ), min( c.y, 1.0 - c.y ) ) / rad;
			// Ellipse: random orientation, aspect 0.55-0.95.
			float ang = r.y * 6.2832;
			float asp = 0.55 + 0.4 * fract( r.x * 13.7 );
			mat2 swM = mat2( cos( ang ), -sin( ang ) / asp, sin( ang ), cos( ang ) / asp );
			vec2 d = swM * ( ( fr - c ) / rad );
			float dl = length( d );
			if ( dl < 1.0 ) {
				swPeb = swPf;
				float hz = sqrt( max( 1.0 - dl * dl, 0.08 ) );
				// Slope back in world axes (transpose of the rotation, aspect undone).
				vec2 sl = -d / hz;
				sl.y /= asp;
				swPebSlope = vec2( cos( ang ) * sl.x - sin( ang ) * sl.y, sin( ang ) * sl.x + cos( ang ) * sl.y ) * 0.2 * swPf;
				swPebR = fract( r.z * 31.0 + r.y );
			} else {
				swPebAO = 1.0 - 0.35 * swPf * ( 1.0 - smoothstep( 1.0, 1.35, dl ) );
				// Cast shadow: march toward the sun in the stone's local frame; a stone ~0.5
				// radii tall shades 0.5 / tan(elevation) radii behind it.
				float swLh = length( swL.xz );
				if ( swLit && swLh > 1e-3 && swL.y > 0.0 ) {
					vec2 ls = swM * ( swL.xz / swLh );
					float k = clamp( 0.5 * swLh / swL.y, 0.0, max( swMargin - 1.4, 0.0 ) );
					float s0 = clamp( -dot( d, ls ) / max( dot( ls, ls ), 1e-4 ), 0.0, k );
					float dm = length( d + ls * s0 );
					swPebShadow = swPf * ( 1.0 - smoothstep( 0.85, 1.1, dm ) );
				}
			}
		}
	}
}
swSlope += swPebSlope;
#endif

vec3 swNSand = normalize( vec3( -swSlope.x, 1.0, -swSlope.y ) );

// Sand albedo by region (bible 2.6).
vec3 swA = ${lin('#C2A075')};
vec3 swB = ${lin('#B08456')};
// Red Emberfall sand; with the old sky (uSandComp) its green and blue are floored so dusk
// shadow is not crushed.
vec3 swRedA = max( ${lin('#B8734A')}, vec3( 0.0, 0.2, 0.09 ) * uSandComp );
vec3 swRedB = max( ${lin('#9A5536')}, vec3( 0.0, 0.13, 0.06 ) * uSandComp );
swA = mix( swA, swRedA, swRed );
swB = mix( swB, swRedB, swRed );
swA = mix( swA, ${lin('#B79A78')}, swDark );
swB = mix( swB, ${lin('#8C7460')}, swDark );
// Tone: B (coarser, darker) in interdune lows and on the lee of the dune skin, A on crests.
float swSkinLee = clamp( dot( swSkin, vec2( 1.0, 0.0 ) ) / 0.13, -1.0, 1.0 ) * ( 1.0 - swSlip );
float swTone = clamp( 0.55 + 0.5 * ( swR1.b - 0.5 ) * swF1 * swRip + 0.32 * swN170 + 0.22 * swN40 + 0.25 * swSlip + 0.2 * swCrest - 0.45 * swConcave + 0.12 * swSkinLee, 0.0, 1.0 );
vec3 swSand = mix( swB, swA, swTone );
swSand *= 1.0 + 0.1 * swN40 + 0.1 * swN170 + 0.05 * swN900;
swSand *= vec3( 1.0 + 0.03 * swN900 + 0.02 * swN170, 1.0, 1.0 - 0.03 * swN900 - 0.02 * swN170 );
// Fresh avalanche on slip faces: paler band under the brink, downslope tongues 2-4 m wide.
if ( swSlip > 0.02 ) {
	float swLum = dot( swSand, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 swSlipCol = mix( swSand, vec3( swLum ), 0.12 ) * 1.04;
	vec2 swDown = normalize( swN0.xz + 1e-5 );
	vec2 swAcr = vec2( -swDown.y, swDown.x );
	const float swTs0 = ${f(MACRO_TILE_M * 1.3)};
	vec2 swTq = vec2( dot( swP.xz, swDown ), dot( swP.xz, swAcr ) ) / swTs0;
	vec2 swTqx = vec2( dot( swDPx.xz, swDown ), dot( swDPx.xz, swAcr ) ) / swTs0;
	vec2 swTqy = vec2( dot( swDPy.xz, swDown ), dot( swDPy.xz, swAcr ) ) / swTs0;
	float swTongue = textureGrad( uMacro, swTq + 0.41, swTqx, swTqy ).a;
	swSlipCol *= 1.0 + 0.36 * ( swTongue - 0.5 );
	swSlipCol *= 1.0 + 0.09 * smoothstep( 0.02, 0.3, swDet.a );
	swSand = mix( swSand, swSlipCol, swSlip );
}
// Grain sorting on ripples: crests paler and finer, troughs darker and coarser.
swSand *= 1.0 + ( 0.22 * ( swR1.b - 0.5 ) * swF1 + 0.12 * ( swR2.b - 0.5 ) * swF2 ) * swRip;
// Wind streaks / drift lines of sorted grains (carry to ~200 m), grain speckle near.
swSand *= 1.0 + 0.09 * swStreakA * ( 1.0 - swSlip ) * ( 1.0 - swRock ) + 0.12 * swSpk * ( 1.0 - swRock );
// Lit crest rim and soft concave foot darkening keep mid-distance forms edged.
swSand *= 1.0 + 0.12 * swCrest * smoothstep( 0.0, 0.3, swNdl0 ) * swTs - 0.08 * swConcave;

// Streamers of sand blowing off the crests, moving downwind (bible 2.7).
float swStreak = 0.0;
// Crest band plus the brink of the slip face the grains blow over.
float swBrink = max( swCrest, swSlip * smoothstep( 0.0, 0.2, swDet.a ) );
if ( swBrink > 0.04 && uWind.z > 0.01 && swDist < 500.0 && swRock < 0.998 ) {
	vec2 swSp = swWc - vec2( uWind.w, 0.0 );
	vec2 swK1 = vec2( 1.0 / 30.0, 1.0 / 2.2 );
	vec2 swK2 = vec2( 1.0 / 11.0, 1.0 / 0.9 );
	float swS1 = textureGrad( uGrain, swSp * swK1, swRdx * swK1, swRdy * swK1 ).b;
	float swS2 = textureGrad( uGrain, ( swWc - vec2( uWind.x, 0.0 ) ) * swK2 + 0.5, swRdx * swK2, swRdy * swK2 ).b;
	swStreak = smoothstep( 0.45, 0.75, swS1 * 0.6 + swS2 * 0.5 ) * smoothstep( 0.04, 0.3, swBrink )
		* smoothstep( 0.05, 0.5, uWind.z ) * ( 1.0 - swRock ) * ( 1.0 - smoothstep( 120.0, 500.0, swDist ) );
}
// Streamers: paler, finer sand; brighter still against a low sun behind them.
float swBack = smoothstep( 0.0, 0.6, -dot( normalize( swV.xz + 1e-5 ), normalize( swL.xz + 1e-5 ) ) ) * smoothstep( 0.35, 0.0, swL.y );
swSand = mix( swSand, swA * ( 1.35 + 0.5 * swBack ), swStreak * 0.85 );

// Wet and damp sand at the oasis shore, disturbed sand in the wake.
swSand *= mix( 1.0, 0.8, swDamp ) * mix( 1.0, 0.55, swWet );
swSand *= 1.0 - 0.3 * vSwWake;
swSand *= swPebAO;
// Pebbles: mid brown varnished, pale chert, red; grey basalt in the Ashen Stair.
vec3 swPebCol = mix( ${lin('#6E5040')}, ${lin('#94785C')}, smoothstep( 0.15, 0.85, swPebR ) );
swPebCol = mix( swPebCol, ${lin('#8A4C34')}, step( 0.82, swPebR ) * 0.8 );
swPebCol = mix( swPebCol, ${lin('#5A534D')}, swDark );
swSand = mix( swSand, swPebCol, swPeb );

// Salt polygons: crisp cracks (antialiased by screen width), raised rims, blistered crust.
vec3 swSaltCol = vec3( 0.0 );
vec2 swSaltSlope = vec2( 0.0 );
if ( swSalt > 0.002 ) {
	vec2 suv = swP.xz / ${f(SALT_TILE_M)};
	vec4 swSc = textureGrad( uSalt, suv, swDPx.xz / ${f(SALT_TILE_M)}, swDPy.xz / ${f(SALT_TILE_M)} );
	vec4 swBl = textureGrad( uMacro, swP.xz / 2.5 + 0.19, swDPx.xz / 2.5, swDPy.xz / 2.5 );
	swSaltSlope = ( swSc.zw - 0.5 ) * 2.4 * swLayerFade( swFp, 0.04 ) + ( swBl.rg - 0.5 ) * 0.3 * swLayerFade( swFp, 0.03 );
	float swFw = fwidth( swSc.r );
	float swCw = max( 0.016, swFw * 0.7 );
	float swCrack = ( 1.0 - smoothstep( swCw - swFw * 0.5, swCw + swFw * 0.5, swSc.r ) ) * ( 1.0 - smoothstep( 0.02, 0.06, swFp ) * 0.6 );
	swSaltCol = ${lin('#E4DED0')} * ( 0.93 + 0.07 * swSc.g ) * ( 0.95 + 0.05 * swN40 ) * ( 1.0 + 0.08 * ( swBl.b - 0.5 ) );
	swSaltCol = mix( swSaltCol, ${lin('#B9AE9A')}, 0.35 * smoothstep( 0.2, 0.0, swSc.r ) );
	swSaltCol = mix( swSaltCol, vec3( 0.16, 0.13, 0.10 ), swCrack );
	// Rims: cleaner, whiter salt pushed up along each crack.
	swSaltCol *= 1.0 + 0.08 * smoothstep( 0.2, 0.06, swSc.r ) * ( 1.0 - swCrack );
	// Thin crust gives way to brown silt at the pan's edge.
	swSaltCol = mix( ${lin('#B9AE9A')}, swSaltCol, smoothstep( 0.0, 0.6, vSwSurf.y ) );
}

// Rock ground: jointed slab pavement with parallax relief and self-shadow (top projection),
// horizontal strata with protruding hard beds and vertical fluting (side projections),
// sand drifted into hollows.
vec3 swRockCol = vec3( 0.0 );
vec3 swNRock = swN0;
float swAccum = 0.0;
float swRockSun = 1.0;
float swRockCav = 0.0;
if ( swRock > 0.002 ) {
	vec3 swBw = pow( abs( swN0 ), vec3( 4.0 ) );
	swBw /= ( swBw.x + swBw.y + swBw.z + 1e-5 );
	float swSide = clamp( swBw.x + swBw.z, 0.0, 1.0 );
	vec4 swSt = vec4( 0.0 ), swStU = vec4( 0.0 ), swStD = vec4( 0.0 ), swStA = vec4( 0.0 );
	float swYp = swP.y;
	if ( swN0.y < 0.86 ) {
		// Bed coordinate: horizontal, warped in 3D (bible 4: 2.5 n(0.015 p) + 0.35 n(0.11 p)).
		swYp = swP.y + 2.5 * swVNoise3( swP * 0.015 ) + 0.35 * swVNoise3( swP * 0.11 + 7.1 );
		float swSy = swYp / ${f(STRATA_REPEAT_M)};
		vec2 swSyD = vec2( 0.0, length( vec2( swDPx.y, swDPy.y ) ) / ${f(STRATA_REPEAT_M)} );
		swSt = textureGrad( uStrata, vec2( 0.5, swSy ), vec2( 0.0 ), swSyD );
		if ( swSide > 0.02 ) {
			swStU = textureGrad( uStrata, vec2( 0.5, swSy + 0.0012 ), vec2( 0.0 ), swSyD );
			swStD = textureGrad( uStrata, vec2( 0.5, swSy - 0.0012 ), vec2( 0.0 ), swSyD );
			// Bed 30 cm above: a hard bed overhanging a soft one shades it from a high sun.
			swStA = textureGrad( uStrata, vec2( 0.5, swSy + ${f(0.3 / STRATA_REPEAT_M)} ), vec2( 0.0 ), swSyD );
		}
	}
	// Top: pavement. Joint / slab layer (19 m, warped by the macro field and turned 0.6 rad,
	// so it never lines up) with parallax occlusion and self-shadow near the camera; 4 m
	// micro layer (weathering, laminae, pits) on the slab surface.
	vec4 swTy = vec4( 0.5, 0.5, 0.5, 0.0 ), swTy2 = vec4( 0.5, 0.5, 0.6, 0.0 );
	float swFd1 = swLayerFade( swFp, 0.10 );
	if ( swBw.y > 0.02 ) {
		vec2 swWo = ( swMac.rg - 0.5 ) * 7.0;
		vec2 swQ = swP.xz + swWo;
		const float swJT = ${f(ROCKJ_TILE_M)};
		vec2 swJdx = swRot( swDPx.xz, 0.6 ) / swJT;
		vec2 swJdy = swRot( swDPy.xz, 0.6 ) / swJT;
		vec2 swHitW = swQ; // world-frame (warped) position of the visible surface
#if SW_Q >= 1
		float swPomF = swLayerFade( swFp, 0.05 ) * smoothstep( 0.6, 0.85, swN0.y );
		if ( swPomF > 0.01 ) {
			// Parallax occlusion through the slab heights (metres: B * RANGE + MIN).
			vec2 swDir = swV.xz / max( swV.y, 0.15 );
			const float swHi = ${f(ROCK_H_MIN + ROCK_H_RANGE)};
			const float swRg = ${f(ROCK_H_RANGE)};
			vec2 swStart = swQ + swDir * swHi;
#if SW_Q >= 2
			const int swNs = 10;
#else
			const int swNs = 4;
#endif
			float swStepD = swRg / float( swNs );
			float swD0 = 0.0, swD1 = swRg;
			for ( int k = 1; k <= swNs; k ++ ) {
				float dd = swStepD * float( k );
				float hh = textureGrad( uRockJ, swRot( swStart - swDir * dd, 0.6 ) / swJT + 0.27, swJdx, swJdy ).b * swRg;
				if ( ( swRg - dd ) - hh <= 0.0 ) {
					swD1 = dd;
					swD0 = dd - swStepD;
					break;
				}
			}
#if SW_Q >= 2
			for ( int k = 0; k < 3; k ++ ) {
				float dm = 0.5 * ( swD0 + swD1 );
				float hh = textureGrad( uRockJ, swRot( swStart - swDir * dm, 0.6 ) / swJT + 0.27, swJdx, swJdy ).b * swRg;
				if ( ( swRg - dm ) - hh <= 0.0 ) swD1 = dm; else swD0 = dm;
			}
#endif
			vec2 swHit = swStart - swDir * swD1;
			swHitW = mix( swQ, swHit, swPomF );
			// Self-shadow: march from the hit toward the sun over the slab steps and lips.
			if ( swLit && swL.y > 0.02 ) {
				vec2 swLs = swL.xz / max( swL.y, 0.08 );
				float swHh = swRg - swD1;
				float swOcc = 0.0;
				for ( int k = 1; k <= 3; k ++ ) {
					float up = 0.014 * float( k * k );
					float hh = textureGrad( uRockJ, swRot( swHit + swLs * up, 0.6 ) / swJT + 0.27, swJdx, swJdy ).b * swRg;
					swOcc = max( swOcc, ( hh - swHh - up ) / 0.006 );
				}
				swRockSun = 1.0 - 0.85 * smoothstep( 0.0, 1.0, swOcc ) * swPomF;
			}
		}
#endif
		swTy2 = textureGrad( uRockJ, swRot( swHitW, 0.6 ) / swJT + 0.27, swJdx, swJdy );
		if ( swFd1 > 0.01 ) swTy = textureGrad( uRock, ( swHitW - swWo ) / ${f(ROCK_TILE_M)}, swDPx.xz / ${f(ROCK_TILE_M)}, swDPy.xz / ${f(ROCK_TILE_M)} );
	}
	// Sides: the detail projected on both vertical planes, weighted (no hard switch).
	vec4 swTs4 = vec4( 0.5, 0.5, 0.5, 0.0 );
	vec3 swGSide = vec3( 0.0 );
	float swFlute = 0.0;
	if ( swSide > 0.02 ) {
		float swWx = swBw.x / max( swSide, 1e-4 );
		vec2 swSdx = vec2( 1.0, 2.2 ) / ${f(ROCK_TILE_M)};
		vec4 swTx = vec4( 0.5, 0.5, 0.5, 0.0 ), swTz = vec4( 0.5, 0.5, 0.5, 0.0 );
		if ( swWx > 0.03 ) swTx = textureGrad( uRock, swP.zy * swSdx, swDPx.zy * swSdx, swDPy.zy * swSdx );
		if ( swWx < 0.97 ) swTz = textureGrad( uRock, swP.xy * swSdx + 0.5, swDPx.xy * swSdx, swDPy.xy * swSdx );
		swTs4 = mix( swTz, swTx, swWx );
		vec2 swSsx = ( swTx.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)};
		vec2 swSsz = ( swTz.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)};
		float swFdS = swLayerFade( swFp, 0.06 );
		// Hard beds stand proud of soft ones: slope from the hardness change across beds.
		float swLedge = clamp( ( swStU.a - swStD.a ) / ( 0.0024 * ${f(STRATA_REPEAT_M)} ), -3.0, 3.0 ) * 0.35 * swLayerFade( swFp, 0.4 );
		// Vertical fluting: rills 1-3 m apart running down the face.
		vec3 swTu = normalize( vec3( swN0.z, 0.0, -swN0.x ) + 1e-5 );
		float swU = dot( swP.xz, swTu.xz );
		float swUw = swU / 1.7 + 0.9 * swVNoise1( swP.y / 9.0 + 3.0 );
		float swFl = ( swVNoise1( swUw + 0.05 ) - swVNoise1( swUw - 0.05 ) ) / 0.1;
		swFlute = swFl * 0.18 * swLayerFade( swFp, 0.5 );
		swGSide = vec3( 0.0, 0.0, 1.0 ) * swSsx.x * swWx * swFdS + vec3( 1.0, 0.0, 0.0 ) * swSsz.x * ( 1.0 - swWx ) * swFdS
			+ vec3( 0.0, 1.0, 0.0 ) * ( mix( swSsz.y, swSsx.y, swWx ) * 2.2 * swFdS + swLedge ) + swTu * swFlute;
		// Overhang shadow under a hard bed.
		if ( swLit ) swRockSun *= 1.0 - 0.6 * swSide * clamp( ( swStA.a - swSt.a ) * 2.5, 0.0, 1.0 ) * smoothstep( 0.15, 0.6, swL.y ) * swLayerFade( swFp, 0.3 );
	}
	// Slab layer slopes are physical in its rotated frame: turn them back to world axes.
	vec2 swRs = ( swTy.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)} * swFd1 + swRot( ( swTy2.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)}, -0.6 ) * swLayerFade( swFp, 0.4 );
	float swRh = mix( swTy.b, 0.5, 1.0 - swFd1 ) * 0.45 + swTy2.b * 0.55;
	swRockCav = max( swTy.a * swFd1, swTy2.a * 0.9 * swLayerFade( swFp, 0.06 ) );
	vec3 swGTop = vec3( swRs.x, 0.0, swRs.y );
	vec3 swGr = swGTop * swBw.y + swGSide * swSide;
	swNRock = normalize( swN0 - ( swGr - dot( swGr, swN0 ) * swN0 ) );
	// Albedo: pavement in its own palette (bleached beds to varnished red-brown), beds on
	// faces, cavity AO 0.6.
	float swH = mix( swRh, swTs4.b, swSide );
	vec3 swPave = mix( ${lin('#9A5E40')}, ${lin('#C9A983')}, smoothstep( -0.4, 1.4, swN170 + ( swTy2.b - 0.6 ) * 0.8 + 0.6 * swN40 ) );
	swPave = mix( swPave, ${lin('#8E4B33')}, smoothstep( 0.2, 0.8, swTy2.a + 0.4 * swN40 ) * 0.5 );
	swPave = mix( swPave, ${lin('#573A2E')}, smoothstep( 0.4, 0.8, swN40 * 0.7 + ( 0.6 - swTy2.b ) * 0.9 ) * 0.55 );
	// Pavement vs bed colour from the blurred slope: terraced cliffs never show the mesh.
	vec3 swBed = mix( swSt.rgb, swPave, smoothstep( 0.62, 0.9, swNyB ) );
	swRockCol = swBed * ( 0.82 + 0.36 * swH ) * ( 1.0 - 0.6 * swRockCav );
	swRockCol *= 1.0 + 0.08 * swN40 + 0.06 * swFlute;
	if ( abs( swN0.y ) < 0.45 ) {
		vec3 swTu2 = normalize( vec3( swN0.z, 0.0, -swN0.x ) + 1e-5 );
		float swVar = smoothstep( 0.35, 0.8, textureGrad( uMacro, vec2( dot( swP.xz, swTu2.xz ) / 12.0, swP.y / 140.0 ) + 0.1, vec2( 0.0 ), vec2( 0.0 ) ).b ) * ( 1.0 - smoothstep( 0.2, 0.45, abs( swN0.y ) ) );
		swRockCol = mix( swRockCol, ${lin('#573A2E')} * 1.2, swVar * 0.5 );
	}
	// Ashen Stair basalt caps (#4A4541, not black), strongest on up-facing surfaces.
	swRockCol = mix( swRockCol, ${lin('#4A4541')} * ( 0.8 + 0.5 * swH ) * ( 1.0 - 0.4 * swRockCav ), swDark * ( 0.55 + 0.45 * smoothstep( 0.5, 0.9, swN0.y ) ) );
	// Sand drifted into hollows and onto ledges, thicker toward the sand edge. Driven by the
	// smoothed slope and world noise, never by single texels.
	// Sand fills the open joints and the lowest slabs; most slab tops stay bare.
	float swHollow = ( 0.6 - swTy2.b ) * 0.5 + swTy2.a * 0.5 + swTy.a * 0.45 * swFd1 + ( 1.0 - swRock ) * 0.9 + swN40 * 0.15;
	swAccum = smoothstep( 0.72, 0.9, swNyM ) * smoothstep( 0.42, 0.6, swHollow );
	swAccum = max( swAccum, smoothstep( 0.82, 0.97, swNyM ) * 0.25 * ( 0.5 + 0.5 * swN40 ) );
	swNRock = normalize( mix( swNRock, swNSand, swAccum ) );
	swNRock = normalize( swNRock + vec3( -swPebSlope.x, 0.0, -swPebSlope.y ) * smoothstep( 0.5, 0.8, swN0.y ) );
}

vec3 swAlb = mix( swSand, swSaltCol, swSalt );
vec3 swRockFinal = mix( swRockCol, swSand * 0.97, swAccum );
swRockFinal = mix( swRockFinal * swPebAO, swPebCol, swPeb );
swAlb = mix( swAlb, swRockFinal, swRock );
// Contact darkening along the sand / rock line.
swAlb *= 1.0 - 0.22 * swRock * ( 1.0 - swRock ) * 4.0 * ( 1.0 - swAccum );

// Grazing-angle desaturation (bible 2.4): pale toward the horizon.
vec3 swNW;
{
	vec3 swNS = normalize( vec3( -( swSlope.x + swSaltSlope.x * swSalt ), 1.0, -( swSlope.y + swSaltSlope.y * swSalt ) ) );
	swNW = normalize( mix( swNS, swNRock, swRock ) );
	float swGraz = pow( 1.0 - clamp( dot( swNW, swV ), 0.0, 1.0 ), 3.0 );
	float swLumA = dot( swAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
	swAlb = mix( swAlb, vec3( swLumA ) * vec3( 1.03, 1.0, 0.96 ), 0.25 * swGraz * ( 1.0 - swRock ) );
}
// Old-sky compensation (see docs/notes/sand.md): 0 once sky.js follows bible Table 1A.
swAlb *= 1.0 + 0.18 * uSandComp;
diffuseColor.rgb = swAlb;

// Roughness: ripple variance moves into roughness as the ripples leave the screen.
float swRough = clamp( sqrt( 0.8 * 0.8 + 2.0 * swLost * swRip * 0.03 ) + 0.12 * ( swR1.a - 0.5 ) * swF1, 0.6, 0.97 );
swRough = mix( swRough, mix( 0.75, 0.6, smoothstep( 0.0, 0.6, vSwSurf.y ) ), swSalt );
swRough = mix( swRough, 0.85, swRock * ( 1.0 - swAccum ) );
swRough = mix( swRough, 0.6, swDamp );
swRough = mix( swRough, 0.3, swWet );
// Cavity on the ambient: ripple troughs, rock joints.
float swCav = mix( 1.0, 0.85 + 0.3 * swR1.b, swF1 * swRip * 0.8 ) * mix( 1.0, 0.9 + 0.2 * swR2.b, swF2 * swRip * 0.6 ) * mix( 1.0, 1.0 - 0.6 * swRockCav, swRock * ( 1.0 - swAccum ) );

// Sun factor: far terrain self-shadow, ripple trough and rock self-shadow, pebble shadows.
float swSunFactor = swTs * mix( 1.0, swTrough, swSunUp ) * ( 1.0 - 0.85 * swPebShadow ) * mix( 1.0, swRockSun, swRock * ( 1.0 - swAccum ) );
// Debug views (uSwDebug, see docs/notes/sand.md): 1 wet, 2 rock, 3 slip, 4 far shadow,
// 5 crest, 6 concave, 7 steep blend.
if ( uSwDebug > 0.5 ) {
	int swDm = int( uSwDebug + 0.5 );
	float swDv = swDm == 1 ? max( swWet, swDamp * 0.5 ) : swDm == 2 ? swRock : swDm == 3 ? swSlip : swDm == 4 ? swTs : swDm == 5 ? swCrest : swDm == 6 ? swConcave : swSteep;
	diffuseColor.rgb = vec3( 0.0 );
	totalEmissiveRadiance = vec3( swDv );
}
`;

const FRAG_NORMAL = /* glsl */ `
normal = normalize( ( viewMatrix * vec4( swNW, 0.0 ) ).xyz );
`;

const FRAG_LIGHTS = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 )
{
	// directLight holds the (shadowed) key light after the loop.
	float swNdl = dot( geometryNormal, directLight.direction );
	float swNdv = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
	float swLdv = dot( directLight.direction, geometryViewDir );
	float swSandW = ( 1.0 - swRock * ( 1.0 - swAccum ) ) * ( 1.0 - swSalt * 0.6 );
	// Oren-Nayar sigma 0.5 relative to Lambert: rough sand is brighter looking down-sun.
	float swS = swLdv - swNdl * swNdv;
	float swT = swS > 0.0 ? max( max( swNdl, swNdv ), 1e-3 ) : 1.0;
	float swOn = 0.784 + 0.331 * swS / swT;
	reflectedLight.directDiffuse += directLight.color * max( swNdl, 0.0 ) * BRDF_Lambert( diffuseColor.rgb ) * ( swOn - 1.0 ) * swSandW;
	reflectedLight.directSpecular *= mix( 1.0, 0.5, swSandW * ( 1.0 - swSalt ) * ( 1.0 - swWet ) );
	// Narrow warm terminator wrap (wider than 0.15 flattens the dunes).
	float swWrap = clamp( ( swNdl + 0.12 ) / 1.12, 0.0, 1.0 ) - clamp( swNdl, 0.0, 1.0 );
	reflectedLight.directDiffuse += directLight.color * swWrap * BRDF_Lambert( diffuseColor.rgb ) * vec3( 1.0, 0.72, 0.54 ) * 0.6 * swSandW;
#if SW_Q >= 1
	// Glitter: grain facets catching the sun, near the camera only, lit pixels only.
	if ( swLit && swNdl > 0.0 && swFp < 0.03 ) {
		vec3 swLW = ( vec4( directLight.direction, 0.0 ) * viewMatrix ).xyz;
		vec3 swHW = normalize( swLW + swV );
		float swGl = 5.0 * swGlitter( swP, swNW, swHW, 0.006, swFp, 0.35 );
#if SW_Q >= 2
		swGl += 3.0 * swGlitter( swP + 0.37, swNW, swHW, 0.03, swFp, 0.5 );
#endif
		swGl *= ( 1.0 - swRock ) * ( 1.0 - swWet ) * ( 1.0 - swPeb );
		reflectedLight.directSpecular += directLight.color * swGl * mix( 1.0, 0.5, swSalt );
	}
#endif
}
#endif
#if ( NUM_HEMI_LIGHTS > 0 )
// Wet and damp sand reflect the sky (no environment map on the terrain).
if ( swWet + swDamp > 0.001 ) {
	float swNdvW = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
	float swFr = 0.02 + 0.98 * pow( 1.0 - swNdvW, 5.0 );
	reflectedLight.indirectSpecular += hemisphereLights[ 0 ].skyColor * min( swFr, 0.35 ) * ( swWet * 0.35 + swDamp * 0.1 );
}
#endif
`;

// After <aomap_fragment>: cavity on the ambient (ripple troughs, rock joints).
const FRAG_AO = /* glsl */ `
reflectedLight.indirectDiffuse *= swCav;
`;

/**
 * Replace a chunk include in shader source, reporting (not throwing) if it is missing.
 * @param {string} src
 * @param {string} include e.g. '#include <map_fragment>'
 * @param {string} code
 * @param {'replace'|'after'} mode
 */
function patch(src, include, code, mode) {
  if (!src.includes(include)) {
    console.error(`[sandMaterial] shader anchor not found: ${include}`);
    return src;
  }
  return src.replace(include, mode === 'after' ? `${include}\n${code}` : code);
}

/** 1x1 flat tile-detail texture for materials not bound to a tile. */
function flatDetail() {
  const t = new THREE.DataTexture(new Uint16Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  t.needsUpdate = true;
  return t;
}

/**
 * Create the shared terrain material.
 * @param {import('./textures.js').TerrainTextures} tex
 * @param {{ quality?: string, shadowUniforms?: Record<string, {value: any}>, sandComp?: number }} [opts]
 *   sandComp: 1 = brighten the albedo for the foundation sky (no bible Table 1A light levels).
 * @returns {{ material: THREE.MeshStandardMaterial, depthMaterial: THREE.MeshDepthMaterial,
 *   uniforms: Record<string, {value: any}>,
 *   createTileMaterial: (detail: THREE.Texture, rect: THREE.Vector4) => THREE.MeshStandardMaterial,
 *   setQuality: (name: string) => void,
 *   update: (wind: {dir: THREE.Vector2, strength: number}, t: number, dt?: number, sunDir?: THREE.Vector3) => void }}
 */
export function createSandMaterial(tex, opts = {}) {
  const uniforms = {
    uRipple: { value: tex.ripple },
    uGrain: { value: tex.grain },
    uMacro: { value: tex.macro },
    uRock: { value: tex.rock },
    uRockJ: { value: tex.rockJ },
    uSalt: { value: tex.salt },
    uStrata: { value: tex.strata },
    uWindDir: { value: new THREE.Vector2(PREVAILING_WIND.x, PREVAILING_WIND.z) },
    uWind: { value: new THREE.Vector4(PREVAILING_WIND.x, PREVAILING_WIND.z, 0.4, 0) },
    uWakePoints: { value: Array.from({ length: WAKE_POINT_COUNT }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uRippleAmount: { value: 1 },
    uSwDebug: { value: 0 },
    uSandComp: { value: opts.sandComp ?? 0 },
    ...(opts.shadowUniforms || terrainShadowStubUniforms()),
  };
  let tier = QUALITY_TIER[opts.quality] ?? 1;
  /** @type {Set<THREE.MeshStandardMaterial>} */
  const materials = new Set();
  const flat = flatDetail();

  function onBeforeCompile(shader, tileUniforms) {
    Object.assign(shader.uniforms, uniforms, tileUniforms);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', VERT_PARS, 'after');
    vs = patch(vs, '#include <beginnormal_vertex>', VERT_NORMAL, 'after');
    vs = patch(vs, '#include <begin_vertex>', VERT_BEGIN, 'after');
    shader.vertexShader = vs;
    let fs = shader.fragmentShader;
    fs = patch(fs, '#include <common>', FRAG_PARS, 'after');
    fs = patch(fs, '#include <map_fragment>', FRAG_ALBEDO, 'replace');
    fs = patch(fs, '#include <roughnessmap_fragment>', 'float roughnessFactor = swRough;', 'replace');
    fs = patch(fs, '#include <normal_fragment_maps>', FRAG_NORMAL, 'replace');
    // Far terrain shadow and ripple self-shadow scale the key light before it is applied.
    fs = fs.replace(
      '#include <lights_fragment_begin>',
      THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= swSunFactor;',
      ),
    );
    fs = patch(fs, '#include <lights_fragment_maps>', FRAG_LIGHTS, 'after');
    fs = patch(fs, '#include <aomap_fragment>', FRAG_AO, 'after');
    shader.fragmentShader = fs;
  }

  /**
   * @param {THREE.Texture} detail
   * @param {THREE.Vector4} rect
   */
  function makeMaterial(detail, rect) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    m.name = 'sandwake-terrain';
    m.defines = { SW_Q: tier };
    const tileUniforms = { uTileDetail: { value: detail }, uTileRect: { value: rect } };
    m.userData.tileUniforms = tileUniforms;
    m.onBeforeCompile = (shader) => {
      onBeforeCompile(shader, tileUniforms);
      m.userData.shader = shader;
    };
    m.customProgramCacheKey = () => `sandwake-terrain-3-q${tier}`;
    materials.add(m);
    return m;
  }

  const material = makeMaterial(flat, new THREE.Vector4(0, 0.5, 0, 0));

  // Shadow-pass material with the same wake displacement, so swells and troughs cast and
  // receive the right shadows (terrain.js assigns it as each tile's customDepthMaterial).
  // The caster is pushed away from the light along the light ray (0.5 m, more on surfaces
  // the light grazes, at most 3 m): the shadow outline is unchanged, but the terrain no
  // longer shadows itself through depth quantisation at low sun (no acne or striping), while
  // anything standing more than a few metres behind a crest still falls into its shadow.
  const depthMaterial = new THREE.MeshDepthMaterial(); // same packing as three's default shadow material
  depthMaterial.name = 'sandwake-terrain-depth';
  const castDir = { value: new THREE.Vector3(0, 1, 0) };
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uWakePoints = uniforms.uWakePoints;
    shader.uniforms.uCastDir = castDir;
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', `uniform vec4 uWakePoints[${WAKE_POINT_COUNT}];\nuniform vec3 uCastDir;`, 'after');
    vs = patch(
      vs,
      '#include <begin_vertex>',
      `${DEPTH_WAKE}
{
	float swC = max( dot( normal, uCastDir ), 0.08 );
	float swPush = min( 0.5 + 0.3 * sqrt( max( 1.0 - swC * swC, 0.0 ) ) / swC, 3.0 );
	transformed -= uCastDir * swPush;
}`,
      'after',
    );
    shader.vertexShader = vs;
  };
  depthMaterial.customProgramCacheKey = () => 'sandwake-terrain-depth-2';

  // Streamer scroll phases in metres along the wind (periods match swK1 / swK2 in the shader).
  let phase1 = 0;
  let phase2 = 0;
  let lastT = null;

  return {
    material,
    depthMaterial,
    /** Direction toward the shadow-casting light (terrain.js keeps it current). */
    castDir,
    uniforms,
    createTileMaterial: makeMaterial,
    /** @param {THREE.MeshStandardMaterial} m */
    releaseTileMaterial(m) {
      materials.delete(m);
      m.dispose();
    },
    /** @param {string} name quality preset name */
    setQuality(name) {
      const q = QUALITY_TIER[name] ?? 1;
      if (q === tier) return;
      tier = q;
      for (const m of materials) {
        m.defines.SW_Q = q;
        m.needsUpdate = true;
      }
    },
    /**
     * @param {{dir: THREE.Vector2, strength: number}} wind
     * @param {number} t elapsed seconds
     * @param {number} [dt] frame seconds (derived from successive t when omitted)
     * @param {THREE.Vector3} [sunDir] world direction toward the sun
     */
    update(wind, t, dt, sunDir) {
      if (dt === undefined) dt = lastT === null ? 0 : Math.max(0, Math.min(0.1, t - lastT));
      lastT = t;
      phase1 = (phase1 + dt * (5 + 9 * wind.strength)) % 30;
      phase2 = (phase2 + dt * (8 + 9 * wind.strength)) % 11;
      // x: fine streamer phase, y: unused, z: gust strength, w: broad streamer phase.
      uniforms.uWind.value.set(phase2, 0, wind.strength, phase1);
      if (sunDir) uniforms.uSunDirW.value.copy(sunDir);
    },
    dispose() {
      for (const m of materials) m.dispose();
      materials.clear();
      depthMaterial.dispose();
      flat.dispose();
    },
  };
}
