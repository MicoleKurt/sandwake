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
import { sampleLook, createPropLook } from './terrainLook/propLook.js';
import { WALL_W, WALL_H, WALL_SLOPE } from './rockLook/wallBake.js';

/** Number of wake points accepted by the shader. */
export const WAKE_POINT_COUNT = 16;

/** Quality name -> shader tier (SW_Q define). */
export const QUALITY_TIER = { low: 0, medium: 1, high: 2, ultra: 3 };

const f = (v) => (Number.isInteger(v) ? `${v}.0` : `${v}`);
const RIPPLE_LAMBDA = RIPPLE_TILE_M / RIPPLE_CRESTS;
const RIPPLE_HMAX = (RIPPLE_LAMBDA / 14) * 1.3;
/** Second ripple layer: scale (46 cm), slope / height gain relative to the 11 cm layer. */
const R2_SCALE = 4.108;
/** Ripple coordinate gain per metre of height: crests turn by about this x the cross slope. */
export const RIPPLE_WARP = 0.35;
const R2_GAIN = 0.4;
/** Sand waves (4 m) that carry the middle distance where the 46 cm ripples are too small to draw. */
const R3_SCALE = 36.3;
const R3_GAIN = 0.34;
/** Dune-skin slope gain (baked slopes peak near 0.13, so ~0.15 at the steepest). */
const SKIN_GAIN = 1.15;

const VERT_PARS = /* glsl */ `
#ifdef SW_PROP
uniform vec4 uPropSurf;
uniform vec4 uPropLook;
uniform vec2 uPropNoise;
uniform vec4 uPropLook2;
#else
attribute vec4 aSurf;
attribute vec4 aMisc;
attribute vec4 aLook;
attribute vec4 aLook2;
#endif
varying vec4 vSwLook;
varying vec4 vSwLook2;
varying vec3 vSwNW;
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
#ifdef SW_PROP
{
	// look-terrain I2: sand look on a prop mesh. No wake displacement; world position and
	// normal of the mesh itself.
	swWake = 0.0;
	swWakeGrad = vec2( 0.0 );
	objectNormal = vec3( normal );
	vec4 swPp = vec4( position, 1.0 );
	vec3 swPn = normal;
	// Normals through the inverse transpose (M * n / |column|^2 per axis, exact for
	// rotation x non-uniform scale): a flattened dome must not shade like a tall one.
#ifdef USE_INSTANCING
	swPp = instanceMatrix * swPp;
	{
		vec3 i0 = instanceMatrix[ 0 ].xyz, i1 = instanceMatrix[ 1 ].xyz, i2 = instanceMatrix[ 2 ].xyz;
		swPn = mat3( instanceMatrix ) * ( swPn / vec3( dot( i0, i0 ), dot( i1, i1 ), dot( i2, i2 ) ) );
	}
#endif
	swWorld0 = ( modelMatrix * swPp ).xyz;
	vec3 swC0 = modelMatrix[ 0 ].xyz, swC1 = modelMatrix[ 1 ].xyz, swC2 = modelMatrix[ 2 ].xyz;
	vSwNW = normalize( mat3( modelMatrix ) * ( swPn / vec3( dot( swC0, swC0 ), dot( swC1, swC1 ), dot( swC2, swC2 ) ) ) );
}
#else
vSwNW = vec3( 0.0, 1.0, 0.0 );
#endif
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
#ifdef SW_PROP
vSwSurf = uPropSurf;
vSwMisc = vec4( 0.0, 0.0, uPropNoise );
vSwLook = uPropLook;
vSwLook2 = uPropLook2;
#else
vSwSurf = aSurf;
vSwMisc = aMisc;
vSwLook = aLook;
vSwLook2 = aLook2;
#endif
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
uniform sampler2D uWall;
uniform sampler2D uTileDetail;
uniform vec2 uWindDir;
uniform vec4 uWind;
uniform vec3 uSunDirW;
uniform float uRippleAmount;
uniform float uSwDebug;
uniform float uSandComp;
// v2-terrain S2: ground bounce irradiance (world.atmo uBounceCol); S1: dawn moisture 0..1.
uniform vec3 uBounceCol;
uniform float uDew;
uniform float uSwExposure;
// v2-terrain K4: cloud tile (sky/cloudBake.js), its drift (zw) and x cover, y strength.
uniform sampler2D uSwCloud;
uniform vec4 uSwCloudOff;
uniform vec2 uSwCloudK;
varying vec4 vSwLook2;
varying vec3 vSwWorld;
varying vec4 vSwSurf;
varying vec4 vSwMisc;
varying float vSwWake;
varying vec2 vSwWakeGrad;
varying vec2 vSwTileUv;
varying vec4 vSwLook;
varying vec3 vSwNW;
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
	float lobe = pow( max( dot( fn, H ), 0.0 ), 900.0 );
	// Facets switch on and off as the half vector turns (quantised to ~2 degrees): sparkles
	// twinkle with camera motion instead of sitting still. World-fixed cells.
	vec3 swHq = floor( H * 28.0 );
	lobe *= step( 0.6, swHash13( vec3( id * 0.731, 3.7 ) + swHq * 0.1373 ) );
	// Size in pixels, not metres: about one footprint across, capped at 0.3 cell.
	// v2-terrain S3: a third of a footprint across (1 px), not a bloom-sized blob.
	float rad = min( 0.35 * fp, 0.3 * cell );
	float dm = length( fr + ( r.xy - 0.5 ) * 0.4 ) * cell;
	float grain = 1.0 - smoothstep( 0.4 * rad, 0.8 * rad, dm );
	return lobe * grain * ( 1.0 - smoothstep( 0.4, 0.8, fp / cell ) );
}
// Cliff relief (rockLook/wallBake.js, the tile the mesas use) at (metres along the wall, bed
// metres) / k. Each row is shifted and half of them mirrored, so no repeat climbs the wall.
// xy slope along and up, z height 0..1, w cavity.
vec4 swWall( vec2 p, vec2 dx, vec2 dy, float k ) {
	p /= k;
	float row = floor( p.y / ${f(WALL_H)} );
	vec2 h = fract( sin( vec2( row + k, row * 1.7 + k * 3.1 ) * vec2( 12.9898, 78.233 ) ) * 4375.545 );
	float m = h.y < 0.5 ? -1.0 : 1.0;
	vec2 s = vec2( m / ${f(WALL_W)}, 1.0 / ${f(WALL_H)} );
	vec4 t = textureGrad( uWall, p * s + vec2( h.x, 0.0 ), dx * s / k, dy * s / k );
	t.xy = ( t.xy - 0.5 ) * ${f(WALL_SLOPE)};
	t.x *= m;
	return t;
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
// filters correctly. From the position relative to the camera: thousands of metres from the
// origin a world coordinate steps by 0.2 to 0.5 mm, a tenth of a near pixel, and the noise in
// the derivatives (and in the drawn triangle's normal below) speckled close walls.
vec3 swDPx = ( vec4( dFdx( -vViewPosition ), 0.0 ) * viewMatrix ).xyz;
vec3 swDPy = ( vec4( dFdy( -vViewPosition ), 0.0 ) * viewMatrix ).xyz;
float swFpMax = max( length( swDPx ), length( swDPy ) );
float swFp = sqrt( length( swDPx ) * length( swDPy ) ); // geometric footprint (aniso filtering)

// Macro surface from the true heightfield (tile detail texture) plus the wake bulge.
#ifdef SW_PROP
vec3 swPNw = normalize( vSwNW );
vec4 swDet = vec4( -swPNw.x / max( swPNw.y, 0.05 ), -swPNw.z / max( swPNw.y, 0.05 ), 0.0, 0.0 );
#else
vec4 swDet = texture2D( uTileDetail, vSwTileUv );
#endif
// look-terrain: x form height / 16 m, y interdune floor, z height on the dune, w lag.
// swGate: dunes of 2-6 m; swBig: 6-14 m (only these get the full slip-face paint).
vec4 swLook = vSwLook;
float swGate = smoothstep( 0.125, 0.375, swLook.x );
float swBig = smoothstep( 0.375, 0.875, swLook.x );
vec2 swMs = swDet.rg + vSwWakeGrad;
vec3 swN0 = normalize( vec3( -swMs.x, 1.0, -swMs.y ) );
// Steep faces: a detail texel spans tens of metres of height there and its bilinear
// interpolation smears into blocks; lean on the interpolated vertex normal instead.
vec3 swVN = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
float swSteep = 1.0 - smoothstep( 0.55, 0.75, min( swN0.y, swVN.y ) );
swN0 = normalize( mix( swN0, swVN, swSteep ) );
// Cliffs: benches and risers are narrower than a coarse tile's samples, so its slopes alias (every
// few metres a pixel column took the face for flat ground: pale bars down the wall). The drawn
// triangle spans them and gives the true mean slope. Rock steeper than any dune only.
// swFace: the same for a triangle that joins the floor to the wall. Its lower half lies over
// texels of deep sand, which painted it as a tall sand spike; the vertex mask (above 0 on any
// triangle with a corner on rock) says it is part of the wall.
float swCliff = 0.0;
float swFace = 0.0;
#ifndef SW_PROP
vec3 swGN = cross( swDPy, swDPx );
swGN = normalize( swGN.y < 0.0 ? -swGN : swGN + vec3( 0.0, 1e-9, 0.0 ) );
swFace = ( 1.0 - smoothstep( 0.55, 0.72, swGN.y ) ) * smoothstep( 0.0, 0.02, vSwSurf.x );
swCliff = max( swFace, ( 1.0 - smoothstep( 0.55, 0.72, swGN.y ) ) * smoothstep( 0.0, 0.12, swDet.b ) );
vec3 swCn = mix( swVN, swGN, 0.45 + 0.3 * smoothstep( 60.0, 140.0, swDist ) );
// A floor corner's normal points up and washed the foot of the wall out: there the slope is the
// drawn triangle's, and the heading turns smoothly to the wall's own as the corners take over.
vec2 swCh = swVN.xz + 0.6 * swGN.xz;
swCh *= length( swGN.xz ) / max( length( swCh ), 1e-3 );
swCn = mix( swCn, vec3( swCh.x, swGN.y, swCh.y ), swFace * smoothstep( 0.05, 0.3, swVN.y - swGN.y ) );
swN0 = normalize( mix( swN0, swCn, swCliff ) );
#endif

// Wind frame: x along the prevailing wind (downwind), y along the crests.
vec2 swW = uWindDir;
vec2 swWp = vec2( -swW.y, swW.x );
vec2 swWc = vec2( dot( swP.xz, swW ), dot( swP.xz, swWp ) );
vec2 swRdx = vec2( dot( swDPx.xz, swW ), dot( swDPx.xz, swWp ) );
vec2 swRdy = vec2( dot( swDPy.xz, swW ), dot( swDPy.xz, swWp ) );

// One macro fetch (wind frame): RG dune-skin slope (also the ripple warp), B 40 m noise,
// A wind streaks. 170 m and 900 m tone noises come from the vertices.
float swN170 = vSwMisc.z * 2.0 - 1.0;
float swN900 = vSwMisc.w * 2.0 - 1.0;
// The lookup is bent across the wind by the broad vertex noises, so streaks and skin
// lines curve over hundreds of metres instead of running ruler-straight (veneer look).
vec4 swMac = texture2D( uMacro, ( swWc + vec2( 0.0, 26.0 * swN170 + 60.0 * swN900 ) ) / ${f(MACRO_TILE_M)} );
float swN40 = swMac.b * 2.0 - 1.0;
float swStreakA = swMac.a - 0.5;

// Masks. Smooth slope for masks: blend detail and vertex normals and dither with world
// noise, so rock / sand edges never trace the texel or triangle lattice.
// Rocky or steep ground: masks follow a 4-tap blurred slope (wider than a texel), so
// neither the texel grid nor the triangles show in rock / sand edges.
float swNyM = swN0.y;
float swNyB = swN0.y; // blurred slope only (no per-pixel normal)
#ifndef SW_PROP
if ( swDet.b > 0.06 || swN0.y < 0.8 ) {
	vec2 swTx = 0.9 / vec2( textureSize( uTileDetail, 0 ) );
	vec2 swSb = ( texture2D( uTileDetail, vSwTileUv + vec2( swTx.x, swTx.y ) ).rg + texture2D( uTileDetail, vSwTileUv + vec2( -swTx.x, swTx.y ) ).rg
		+ texture2D( uTileDetail, vSwTileUv + vec2( swTx.x, -swTx.y ) ).rg + texture2D( uTileDetail, vSwTileUv - swTx ).rg ) * 0.25;
	swNyB = 1.0 / sqrt( 1.0 + dot( swSb, swSb ) );
	swNyB = mix( swNyB, swN0.y, swCliff );
	swNyM = mix( swNyB, swN0.y, 0.3 );
}
#endif
swNyM += 0.05 * swN40;
// Slip faces sit at N.y ~0.84; only faces clearly steeper than repose are rock regardless.
// v2-join: only where the rock is near the surface (rock mask above 0: under 0.6 m of sand).
// Star dunes stand steeper than 0.8 in places and showed striped dark rock patches in the sand.
float swRockSteep = smoothstep( 0.74, 0.6, swNyM ) * smoothstep( 0.0, 0.12, swDet.b );
float swRockRaw = mix( clamp( swDet.b, 0.0, 1.0 ), swRockSteep, 1.0 - smoothstep( 0.62, 0.74, swNyM ) );
swRockRaw = max( swRockRaw, swFace );
float swRock = smoothstep( 0.32, 0.62, swRockRaw + 0.06 * swN40 );
#ifdef SW_PROP
// I2 props are sand however steep their own faces are.
swRock = 0.0;
swRockRaw = 0.0;
#endif
float swSalt = clamp( vSwSurf.y, 0.0, 1.0 ) * ( 1.0 - swRock );
float swRed = clamp( vSwSurf.z, 0.0, 1.0 );
float swDark = clamp( vSwSurf.w, 0.0, 1.0 );
float swCrest = smoothstep( 0.06, 0.45, swDet.a ) * ( 1.0 - swSteep ) * swGate;
float swConcave = smoothstep( -0.03, -0.25, swDet.a ) * ( 1.0 - swSteep ) * swGate;
// Crest paint (ripple gap, pale tone, foot darkening) at full strength only on big dunes.
float swCrestP = swCrest * mix( 0.3, 1.0, swBig );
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
// v2-terrain S1: the real slip face from the heightfield profile (aLook2.x), not guessed
// from normals; every slip face belongs to a dune over 1.8 m, so no gate.
// The vertex weight is blurred over one vertex spacing and reaches over the brink onto the
// round crest: cut it where the face is flatter than a slip face (review 1: rings at the brink).
// Review 2: the vertex weight only gates (low thresholds, so its iso-line, which zig-zags
// across the triangles, sits out on the crest or apron); the edge itself is drawn by the
// per-pixel slope, which is smooth, so the brink has no comb of teeth.
float swSlip = smoothstep( 0.04, 0.35, vSwLook2.x ) * ( 1.0 - smoothstep( 0.86, 0.93, swN0.y + 0.012 * swN40 ) ) * ( 1.0 - swRock ) * ( 1.0 - swSteep );
// S5: the disturbed band at the foot of a slip face: where the face eases onto the apron low
// on the dune (by slope, not by the vertex weight's iso-lines, which beaded into ticks).
float swFootK = smoothstep( 0.04, 0.3, vSwLook2.x ) * smoothstep( 0.86, 0.9, swN0.y ) * ( 1.0 - smoothstep( 0.95, 0.985, swN0.y ) ) * ( 1.0 - smoothstep( 0.2, 0.45, swLook.z ) ) * ( 1.0 - swRock );
// Dawn moisture on floors and dune feet (never on the oasis shore terms).
float swDewK = uDew * max( swLook.y, clamp( 1.0 - 2.0 * swLook.z, 0.0, 1.0 ) ) * ( 1.0 - swRock ) * ( 1.0 - swSalt );
// Review 2: ripples thin out over the last metre or two before the brink (the blurred vertex
// slip weight ramps up there) instead of stopping at the slip edge in a comb of troughs.
float swRip = ( 1.0 - swSlip ) * ( 1.0 - 0.75 * smoothstep( 0.0, 0.55, vSwLook2.x ) ) * ( 1.0 - swRock ) * ( 1.0 - swSalt ) * ( 1.0 - max( swWet, swDamp * 0.7 ) ) * ( 1.0 - 0.2 * swDewK ) * uRippleAmount;
// Ripples soften on slopes steeper than 0.35 that are not slip faces.
swRip *= mix( 1.0, 0.6, smoothstep( 0.94, 0.9, swN0.y ) );
// T6: smooth patches without ripples, fewer on coarse floors, none on the damp shore band.
swRip *= mix( 0.45, 1.0, smoothstep( 0.25, 0.65, 0.5 + 0.5 * swN40 + 0.4 * swN170 - 0.25 * swLook.y ) );
// Only the damp band right at the water is smooth (the wet zone attribute spans the whole
// flat beach, so key it on the fragment height instead).
if ( vSwMisc.y > 0.002 ) swRip *= smoothstep( 0.10, 0.35, swP.y - ${f(WATER_LEVEL)} );
// T3: lag gravel sheets on floors and pans, edges broken by the 40 m noise.
float swGrav = swLook.w * smoothstep( 0.35, 0.6, 0.5 + 0.5 * swN40 + 0.15 * swStreakA );
swRip *= 1.0 - 0.5 * swGrav;

// Ripples (bible 2.3): domain-warped wind frame, two incommensurate scales, footprint fade.
float swF1 = swLayerFade( swFp, ${f(RIPPLE_LAMBDA)} );
// The 46 cm layer fades over a long range so it never ends in a visible line.
float swF2 = 1.0 - smoothstep( 0.25, 0.9, swFp / ${f(RIPPLE_LAMBDA * R2_SCALE)} );
// T6: ripple crests bend around the dune flanks: the along-wind ripple coordinate gains
// 0.35 x height, which turns the crests by ~0.35 x the slope across the wind.
// Review 1: at 1.0 x height the crests became height contours (closed rings and chevrons at
// every brink). Back to 0.35 x height: crests bend over the dune without closing.
vec2 swRdxB = swRdx + vec2( ${f(RIPPLE_WARP)} * swDPx.y, 0.0 );
vec2 swRdyB = swRdy + vec2( ${f(RIPPLE_WARP)} * swDPy.y, 0.0 );
vec2 swR1dx = swRdxB / ${f(RIPPLE_TILE_M)};
vec2 swR1dy = swRdyB / ${f(RIPPLE_TILE_M)};
vec2 swR2dx = swRot( swRdxB, 0.16 ) / ${f(RIPPLE_TILE_M * R2_SCALE)};
vec2 swR2dy = swRot( swRdyB, 0.16 ) / ${f(RIPPLE_TILE_M * R2_SCALE)};
vec2 swR1uv = vec2( 0.0 ), swR2uv = vec2( 0.0 );
vec4 swR1 = vec4( 0.5 ), swR2 = vec4( 0.5 );
// Dune-skin slope in the wind frame (3-6 m undulations, Medium and up).
vec2 swSkin = ( swMac.rg - 0.5 ) * ${f(2 * MACRO_SLOPE_MAX)};
float swGrainF = 0.0;
float swGrainC = 0.0;
float swGrainM = 0.0;
float swMot = 0.0;
vec2 swGrSl = vec2( 0.0 );
float swSpk = 0.0;
// Bare rock never reads the sand maps.
if ( swRock < 0.995 ) {
	vec2 swRuv = swWc + ( swMac.rg - 0.5 ) * 0.6 + vec2( ${f(RIPPLE_WARP)} * swP.y, 0.0 );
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
	if ( swF1 > 0.01 ) {
		swR1 = textureGrad( uRipple, swR1uv, swR1dx, swR1dy );
#if SW_Q >= 2
		// S4 no tiling (High+): a second read turned 0.12 rad and offset, blended in 3-6 m
		// patches by the dune skin, contrast restored, so crests change direction and end at
		// patch edges instead of running parallel for metres (review 1: corduroy).
		float swAw = smoothstep( -0.035, 0.035, swSkin.x - 0.6 * swSkin.y + 0.02 * swN40 );
		if ( swAw < 0.99 ) {
			vec4 swR1b = textureGrad( uRipple, swRot( swR1uv, 0.12 ) + vec2( 0.37, 0.61 ), swRot( swR1dx, 0.12 ), swRot( swR1dy, 0.12 ) );
			swR1b.xy = swRot( swR1b.xy - 0.5, -0.12 ) + 0.5;
			float swAk = 1.0 / sqrt( swAw * swAw + ( 1.0 - swAw ) * ( 1.0 - swAw ) );
			swR1 = ( swR1 * swAw + swR1b * ( 1.0 - swAw ) - 0.5 ) * swAk + 0.5;
		}
#endif
	}
	// Grain layer near the camera: micro normal and speckle (bible 2.5).
	swGrainF = swLayerFade( swFp, 0.012 );
	if ( swGrainF > 0.01 ) {
		vec4 swG = textureGrad( uGrain, swP.xz / 0.8, swDPx.xz / 0.8, swDPy.xz / 0.8 );
		swGrSl = ( swG.rg - 0.5 ) * 0.9 * swGrainF * ( 1.0 + 2.0 * swGrav );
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
	// S4 no detail horizon (review 2): a second read of the grain map at 4x its tile
	// (3.2 m: 2.5 cm grains) takes the micro normal and speckle over where the 0.8 m read has
	// faded (from ~3 m), and its broad noise (0.3-3 m mottle) carries to ~40 m, so lit slip
	// faces and floors never turn into a smooth smear between the feet and the ripples' end.
	swGrainC = swLayerFade( swFp, 0.07 ) * ( 1.0 - swGrainF );
#if SW_Q >= 1
	swGrainM = 1.0 - smoothstep( 0.1, 0.3, swFp );
#else
	// Low: the coarse read only where its grain shows (the bottom of the frame), no mottle.
	swGrainM = 0.0;
#endif
	if ( swGrainC + swGrainM > 0.01 ) {
		vec4 swGc = textureGrad( uGrain, swP.xz / 3.2 + 0.23, swDPx.xz / 3.2, swDPy.xz / 3.2 );
		swGrSl += ( swGc.gr - 0.5 ) * 0.9 * swGrainC;
		swSpk += ( swGc.a - 0.5 ) * 1.4 * swGrainC;
		swMot = ( swGc.b - 0.5 ) * swGrainM;
	}
}
vec2 swSl = ( swR1.xy - 0.5 ) * ${f(2 * RIPPLE_SLOPE_MAX)} * swF1 * ( 1.1 - 0.5 * swLook.y );
float swLost = ( 1.0 - swF1 );
#if SW_Q >= 1
swSl += swRot( ( swR2.xy - 0.5 ) * ${f(2 * RIPPLE_SLOPE_MAX)}, -0.16 ) * ${f(R2_GAIN)} * swF2 * ( 0.6 + 0.9 * swLook.y );
swLost += ${f(R2_GAIN)} * ( 1.0 - swF2 );
swSl += swSkin * ${f(SKIN_GAIN)} * ( 1.0 - 0.7 * swSlip ) * ( 1.0 - swSalt );
#endif
swSl *= swRip;
#if SW_Q >= 1
// v3: beyond the ripples the sand was smooth as cloth from a height. Sand waves about 4 m long
// fade in exactly where the 46 cm layer fades out and leave again before they are too small to
// draw; patches of them only, never on slip faces. One read, middle distance only.
float swWave = 0.0;
{
	float swF3 = ( 1.0 - swF2 ) * ( 1.0 - smoothstep( 0.2, 0.7, swFp / ${f(RIPPLE_LAMBDA * R3_SCALE)} ) ) * swRip * ( 0.4 + 0.6 * smoothstep( -0.3, 0.4, swN170 + 0.5 * swN40 ) );
	if ( swF3 > 0.01 ) {
		const float swT3 = ${f(RIPPLE_TILE_M * R3_SCALE)};
		vec4 swR3 = textureGrad( uRipple, swRot( swWc, -0.21 ) / swT3 + 0.13, swRot( swRdx, -0.21 ) / swT3, swRot( swRdy, -0.21 ) / swT3 );
		swSl += swRot( ( swR3.xy - 0.5 ) * ${f(2 * RIPPLE_SLOPE_MAX)}, 0.21 ) * ${f(R3_GAIN)} * swF3;
		swWave = ( swR3.b - 0.5 ) * swF3;
	}
}
#endif
vec2 swSlope = swMs + swSl.x * swW + swSl.y * swWp + swGrSl * ( 1.0 + 0.5 * swSlip + swFootK ) * ( 1.0 - swRock );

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
		float density = 0.012 + 0.5 * swGrav + 0.45 * smoothstep( 0.18, 0.45, swRockRaw ) * ( 1.0 - swRock ) + 0.2 * swDark + 0.1 * swRock;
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

// v2-light step 7: ripples too small to resolve still answer the view. At a low angle the eye
// meets the ripple faces turned toward it, so far flanks lean toward the viewer along the wind:
// far sand differs up-wind and down-wind and changes as you ride. It is a mean: no shimmer.
{
	float swRipVar = 0.025 * min( swLost / 1.4, 1.0 ) * swRip;
	swSlope -= clamp( swRipVar * dot( swV.xz, swW ) / max( dot( swV, swN0 ), 0.06 ), -0.19, 0.19 ) * swW;
}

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
// v2-terrain S1: no outline paint. Tone and value come from continuous physical fields only:
// height on the dune (grains sort by height), the interdune floor, aspect to the wind, the
// real slip face and broad noise. Nothing keyed on crest or concavity lines.
float swTone = clamp( 0.9 + 0.5 * ( swR1.b - 0.5 ) * swF1 * swRip + 0.22 * swN170 + 0.15 * swN40 + 0.20 * ( swLook.z - 0.5 ) - 0.25 * swLook.y + 0.12 * swSkinLee, 0.0, 1.0 );
vec3 swSand = mix( swB, swA, swTone );
{
	// Height on the dune: crest +9% toward yellow, foot -7% toward red.
	float swHz = ( swLook.z - 0.5 ) * 2.0;
	// Review 2: crest +12% (was +9%) so crest : floor reaches 1.12 at noon.
	swSand *= mix( vec3( 1.0 ), vec3( 1.12, 1.135, 1.07 ), max( swHz, 0.0 ) );
	swSand *= mix( vec3( 1.0 ), vec3( 0.95, 0.94, 0.925 ), max( -swHz, 0.0 ) );
	// Interdune floor: coarse lag, -8% and hardly redder (v2-light step 7: light, not paint, now
	// separates crest and floor; the old -12% tint made the floors orange-brown).
	swSand *= mix( vec3( 1.0 ), vec3( 0.92, 0.915, 0.91 ), swLook.y );
	// Aspect to the wind: stoss faces +3%, lee faces that are not slip faces -3%.
	float swAsp = clamp( dot( swN0.xz, swW ) * 5.0, -1.0, 1.0 );
	swSand *= 1.0 - 0.03 * swAsp * ( 1.0 - swSlip );
	// Fresh avalanche sand on the slip face: +6%.
	swSand *= 1.0 + 0.06 * swSlip;
	// Dawn moisture: -10% on floors and feet.
	swSand *= 1.0 - 0.10 * swDewK;
}
// T3: heavy-mineral streaks (dark, slightly violet) on lower windward slopes: in patches
// (about a third of the area), bent by the macro lookup warp, gone by ~300 m. ALU only.
float swPatch = smoothstep( 0.15, 0.55, swN170 ) * smoothstep( -0.2, 0.4, swN900 );
float swStrFade = 1.0 - smoothstep( 0.15, 0.6, swFp );
swSand *= mix( vec3( 1.0 ), vec3( 0.94, 0.93, 0.95 ), smoothstep( 0.55, 0.95, swMac.a ) * swPatch * swStrFade * ( 1.0 - swSlip ) * ( 1.0 - swLook.z ) );
swSand *= 1.0 + 0.06 * swN40 + 0.06 * swN170 + 0.03 * swN900;
swSand *= vec3( 1.0 + 0.03 * swN900 + 0.02 * swN170, 1.0, 1.0 - 0.03 * swN900 - 0.02 * swN170 );
// Fresh avalanche on slip faces: paler band under the brink, downslope tongues 2-4 m wide.
if ( swSlip > 0.02 ) {
	float swLum = dot( swSand, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 swSlipCol = mix( swSand, vec3( swLum ), 0.08 + 0.04 * swBig );
	// Review 1: tongues are read in the FIXED wind frame (lee faces run downwind) and only on
	// faces that do face downwind (weight from the smooth vertex normal). A frame turned per
	// pixel, times a world position thousands of metres out, drew rings and chevrons; an
	// across-wind frame on linear-dune flanks drew bands along the crest.
	float swWA = smoothstep( 0.45, 0.8, dot( normalize( swVN.xz + 1e-5 ), swW ) );
	const float swTs0 = ${f(MACRO_TILE_M * 1.3)};
	// The lobe is a ~200 m-tile feature: magnified within ~12 m it is a blur, so it fades
	// there and the narrow near tongues below carry the face.
	// Review 2: half the contrast past ~30 m (it read as brush strokes in the middle distance).
	float swTgK = 0.36 * swWA * mix( 0.6, 1.0, swBig ) * smoothstep( 4.0, 14.0, swDist ) * ( 1.0 - smoothstep( 80.0, 260.0, swDist ) ) * mix( 1.0, 0.5, smoothstep( 20.0, 40.0, swDist ) );
	if ( swTgK > 0.002 ) {
		float swTongue = textureGrad( uMacro, swWc / swTs0 + 0.41, swRdx / swTs0, swRdy / swTs0 ).a;
		swSlipCol *= 1.0 + swTgK * ( swTongue - 0.5 );
	}
	// S5 near the camera: narrow grainflow tongues, 1-2 m across and ~8 m down the face, from
	// the grain map's broad noise stretched down the face (slip pixels within 40 m only; every
	// tier since review 2: they are what reads on a slip face at the feet, at grazing view).
	if ( swDist < 40.0 && swWA > 0.01 ) {
		const vec2 swKt = vec2( 1.0 / 40.0, 1.0 / 8.0 );
		float swTn = textureGrad( uGrain, swWc * swKt + vec2( 0.31, 0.17 ), swRdx * swKt, swRdy * swKt ).b;
		swSlipCol *= 1.0 + 0.26 * swWA * ( swTn - 0.5 ) * ( 1.0 - smoothstep( 25.0, 40.0, swDist ) );
	}
	swSand = mix( swSand, swSlipCol, swSlip );
}
// Grain sorting on ripples: crests paler and finer, troughs darker and coarser.
swSand *= 1.0 + ( 0.22 * ( swR1.b - 0.5 ) * swF1 + 0.12 * ( swR2.b - 0.5 ) * swF2 ) * swRip;
// Wind streaks / drift lines of sorted grains (carry to ~200 m), grain speckle near.
swSand *= 1.0 + 0.06 * swStreakA * swStrFade * ( 0.35 + 0.65 * swPatch ) * ( 1.0 - swSlip ) * ( 1.0 - swRock ) + 0.12 * swSpk * ( 1.0 + 0.6 * swSlip + 1.2 * swFootK ) * ( 1.0 - swRock );
// S4: grain-size mottle from the coarse grain read (0.3-3 m patches), stronger on slip faces
// where no ripples carry the surface.
swSand *= 1.0 + swMot * ( 0.06 + 0.14 * swSlip ) * ( 1.0 - swRock );
#if SW_Q >= 1
swSand *= 1.0 + 0.14 * swWave;
#endif
// (v2-terrain S1: the crest rim and concave foot darkening are gone: they outlined every
// small dune with a painted band.)
// T3: lag gravel. Near the camera hashed 6 cm stones (15% varnished red-brown); farther the
// mean colour. Kessamir / Narrows grey-brown, Ashen basalt, elsewhere warm brown.
vec3 swGravCol = mix( ${lin('#8A735C')}, ${lin('#7E6A58')}, smoothstep( 0.3, 0.6, swLook.w ) );
swGravCol = mix( swGravCol, ${lin('#5E5650')}, swDark );
swGravCol = mix( swGravCol, ${lin('#6A4636')}, 0.15 ) * 0.9;
if ( swGrav > 0.01 ) {
	// Two sizes of angular stones (3-10 cm and 1-3 cm) in turned grids, many cells empty and the
	// stones in drifts, with grit and sand between. (One round stone in every 10 cm cell, its
	// slope pointing inward, was a sheet of even dimples.)
	float swGcF = swLayerFade( swFp, 0.12 );
	if ( swGcF > 0.0 ) {
		vec3 swGmean = mix( ${lin('#8A735C')}, ${lin('#7E6A58')}, smoothstep( 0.3, 0.6, swLook.w ) );
		swGmean = mix( swGmean, ${lin('#5E5650')}, swDark );
		vec3 swGc = mix( swSand * 0.9, swGmean * 0.95, 0.3 );
		vec2 swGsl = vec2( 0.0 );
		float swGst = 0.0;
#if SW_Q >= 1
		const int swGn = 2;
#else
		const int swGn = 1;
#endif
		for ( int k = 0; k < swGn; k ++ ) {
			float swGcell = k == 0 ? 0.21 : 0.068;
			float swGa = k == 0 ? 0.47 : -0.83;
			vec2 swGq = swRot( swP.xz, swGa ) / swGcell;
			vec2 swGi = floor( swGq );
			vec3 swGh = swHash32( swGi + 19.1 + 40.0 * float( k ) );
			// Drifts of stones about a metre across, and bare sand between them.
			float swGcl = 0.5 + 0.5 * swVNoise1( dot( swGi, vec2( 0.31, 0.17 ) ) * swGcell * 7.0 ) * swVNoise1( dot( swGi, vec2( -0.19, 0.29 ) ) * swGcell * 7.0 + 31.0 );
			if ( swGh.z > 0.12 + 0.75 * swGcl * swGrav ) continue;
			float swGz = fract( swGh.z * 37.0 );
			float swGrd = 0.09 + 0.2 * swGz * swGz; // radius in cells (never leaves its cell)
			vec2 swGd = ( fract( swGq ) - 0.5 - ( swGh.xy - 0.5 ) * 0.4 ) / swGrd;
			float swGt = swGh.x * 40.0;
			swGd = swRot( swGd, swGt );
			swGd.y *= 1.15 + 0.6 * swGh.y;
			// Outline: a broken pebble, the largest of three flats and a circle.
			float swGr = max( max( 1.05 * swGd.x + 0.3 * swGd.y, -1.1 * swGd.x + 0.45 * swGd.y ), max( -1.12 * swGd.y, 0.9 * length( swGd ) ) );
			float swGaa = clamp( swFp / ( swGrd * swGcell ), 0.08, 1.0 );
			float swStone = 1.0 - smoothstep( 1.0 - swGaa, 1.0, swGr );
			vec3 swGs = mix( swGmean, ${lin('#6A4636')}, step( 0.82, swGh.x ) ) * ( 0.5 + 0.65 * fract( swGh.y * 13.0 ) );
			swGc *= 1.0 - 0.3 * ( 1.0 - smoothstep( 1.0, 1.5, swGr ) );
			swGc = mix( swGc, swGs, swStone );
			// (a slope: it falls away from the middle, so the stone stands up)
			vec2 swGo = -swGd * vec2( 1.0, 1.4 ) * ( 0.25 + 0.75 * smoothstep( 0.35, 0.9, swGr ) );
			swGsl = mix( swGsl, swRot( swGo, -swGt - swGa ), swStone );
			swGst = max( swGst, swStone );
		}
		swGravCol = mix( swGravCol, swGc, swGcF );
#if SW_Q >= 1
		// (ripples do not run over a stone)
		swSlope = mix( swSlope, swMs + 0.7 * swGsl, swGst * swGcF * min( swGrav * 1.5, 1.0 ) );
#endif
	}
	swSand = mix( swSand, swGravCol, swGrav * 0.85 );
}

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
// T5: at most +8%, only on big crests in real wind, and only where the key light falls.
swStreak *= swBig * smoothstep( 0.45, 0.6, uWind.z ) * swTs * swSunUp * smoothstep( 0.0, 0.3, swNdl0 );
// Review 1: within ~15 m the streamer bands are magnified into pale stains on the ground (the
// moving grains near the feet are the saltation sheet's job).
swStreak *= smoothstep( 8.0, 22.0, swDist );
swSand = mix( swSand, swSand * ( 1.08 + 0.04 * swBack ), swStreak );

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
float swSaltBl = 0.5;
if ( swSalt > 0.002 ) {
	// T7: the tile is read at 1.5x (polygons ~1.3-2.5 m); blisters on a 7 m tile.
	const float swSaltT = ${f(SALT_TILE_M / 1.5)};
	vec2 suv = swP.xz / swSaltT;
	vec4 swSc = textureGrad( uSalt, suv, swDPx.xz / swSaltT, swDPy.xz / swSaltT );
	vec4 swBl = textureGrad( uMacro, swP.xz / 7.0 + 0.19, swDPx.xz / 7.0, swDPy.xz / 7.0 );
	// Far pan: ridge relief and blister sheen fade out with the footprint (no lattice).
	float swSaltNear = 1.0 - smoothstep( 0.03, 0.12, swFp );
	swSaltBl = mix( 0.5, swBl.b, swSaltNear );
	// T7 ridge: one smooth pressure ridge centred on the crack (3 cm high, ~7 cm half width),
	// its slope taken analytically from the distance-to-crack channel. The baked slope texels
	// beaded along the cracks, so they only shape the polygon interiors now.
	float swSe = swSc.r * ${f((0.25 * SALT_TILE_M) / 12 / 1.5)}; // metres to the crack
	vec2 swSeD = vec2( dFdx( swSc.r ), dFdy( swSc.r ) );
	float swSdet = swDPx.x * swDPy.z - swDPx.z * swDPy.x;
	vec2 swSg = vec2( swSeD.x * swDPy.z - swDPx.z * swSeD.y, swDPx.x * swSeD.y - swSeD.x * swDPy.x ) * sign( swSdet );
	swSg /= max( length( swSg ), 1e-9 );
	float swSrh = 0.03 * exp( - swSe * swSe / 0.0049 );
	vec2 swSrs = swSg * ( - 2.0 * swSe / 0.0049 ) * swSrh * smoothstep( 0.0, 0.012, swSe );
	float swSin = smoothstep( 0.10, 0.20, swSe );
	swSaltSlope = ( ( swSc.zw - 0.5 ) * ( SW_Q >= 1 ? 2.2 : 1.8 ) * swSin + swSrs * 1.6 ) * swLayerFade( swFp, 0.04 ) + ( swBl.rg - 0.5 ) * 0.3 * swLayerFade( swFp, 0.08 );
	float swFw = fwidth( swSc.r );
	// T7: the crack itself is a hairline (<= 1 px); the polygon edge reads as a pale ridge.
	float swCw = max( 0.008, swFw * 0.5 );
	float swCrack = ( 1.0 - smoothstep( swCw - swFw * 0.5, swCw + swFw * 0.5, swSc.r ) ) * ( 1.0 - smoothstep( 0.02, 0.06, swFp ) * 0.6 );
	swSaltCol = ${lin('#E4DED0')} * ( 0.93 + 0.07 * swSc.g ) * ( 0.95 + 0.05 * swN40 ) * ( 1.0 + 0.08 * ( swBl.b - 0.5 ) );
	swSaltCol = mix( swSaltCol, ${lin('#B9AE9A')}, 0.35 * smoothstep( 0.2, 0.0, swSc.r ) );
	// T7: raised ridges of cleaner, whiter salt along each crack (not black thread); the
	// open crack is only a faint centre line. Tone patches larger than a polygon.
	float swRidge = smoothstep( 0.2, 0.04, swSc.r ) * mix( 0.35, 1.0, swSaltNear );
	swSaltCol = mix( swSaltCol, ${lin('#EFEBE2')} * 1.1, swRidge * 0.8 );
	swSaltCol = mix( swSaltCol, ${lin('#B9AE9A')}, swCrack * 0.3 );
	swSaltCol = mix( swSaltCol, ${lin('#CFC6B4')}, 0.3 * smoothstep( 0.15, 0.85, 0.5 + 0.35 * swN40 + 0.25 * swN170 ) * ( 1.0 - swRidge ) );
	// Tone patches tens of metres across: value +-8% and a silt tint where the crust is thin.
	// (Noon salt sits on the tone curve's shoulder, where +-10% in albedo does not show: the
	// stained patches go most of the way to silt so they read as tan against white.)
	swSaltCol *= 0.94 + 0.10 * clamp( 0.8 * swN40 + 0.5 * swN170, -1.0, 1.0 );
	swSaltCol = mix( swSaltCol, ${lin('#B9AE9A')} * 0.9, 0.7 * smoothstep( 0.05, 0.5, 0.75 * swN40 + 0.4 * swN170 - 0.2 * swN900 ) * ( 1.0 - 0.5 * swRidge ) );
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
// (prop meshes are sand only: they must not even hold the rock samplers, some add their own)
#ifndef SW_PROP
if ( swRock > 0.002 ) {
	vec3 swBw = pow( abs( swN0 ), vec3( 4.0 ) );
	swBw /= ( swBw.x + swBw.y + swBw.z + 1e-5 );
	float swSide = clamp( swBw.x + swBw.z, 0.0, 1.0 );
	vec4 swSt = vec4( 0.0 );
	float swYp = swP.y;
	// Sides: block relief on the dominant side axis, at its own size and at 4.3 times (what a
	// cliff shows from 100 m on). The axis is a world axis: a coordinate turned with the
	// per-pixel normal, thousands of metres from the origin, drew contour moire on every wall.
	float swFa = step( swBw.z, swBw.x );
	vec4 swW1 = vec4( 0.0, 0.0, 0.4, 0.0 ), swW4 = swW1;
	vec4 swD1 = vec4( 0.5, 0.5, 0.5, 0.0 );
	float swUp = 0.0; // hardness 0.3 m up the section minus here: a bed overhanging this one
	vec2 swWq = vec2( swFa > 0.5 ? swP.z : swP.x, swP.y );
	vec2 swWqx = vec2( swFa > 0.5 ? swDPx.z : swDPx.x, swDPx.y );
	vec2 swWqy = vec2( swFa > 0.5 ? swDPy.z : swDPy.x, swDPy.y );
	// (Every pixel that shows any bed colour needs it: swBed below mixes by the blurred slope.
	// Testing swN0.y alone left the colour black where the two slopes disagree at a ledge.)
	if ( swN0.y < 0.86 || swNyB < 0.9 ) {
		// Bed coordinate: horizontal, warped in 3D (bible 4: 2.5 n(0.015 p) + 0.35 n(0.11 p)).
		swYp = swP.y + 2.5 * swVNoise3( swP * 0.015 ) + 0.35 * swVNoise3( swP * 0.11 + 7.1 );
		swWq.y = swYp;
		if ( swSide > 0.02 ) {
			swW1 = swWall( swWq, swWqx, swWqy, 1.0 );
			swW4 = swWall( swWq, swWqx, swWqy, 4.3 );
#if SW_Q >= 1
			// Near a corner of the plan the higher block of the two axes wins (no ghosting).
			float swEven = ( swBw.x - swBw.z ) / max( swBw.x + swBw.z, 1e-4 );
			if ( abs( swEven ) < 0.3 ) {
				vec4 swO1 = swWall( vec2( swFa > 0.5 ? swP.x : swP.z, swYp ), vec2( swFa > 0.5 ? swDPx.x : swDPx.z, swDPx.y ), vec2( swFa > 0.5 ? swDPy.x : swDPy.z, swDPy.y ), 1.0 );
				if ( swO1.z - swW1.z > abs( swEven ) * 2.0 ) { swW1 = swO1; swFa = 1.0 - swFa; swW4.x = 0.0; }
			}
			if ( swLayerFade( swFp, 0.06 ) > 0.01 ) swD1 = textureGrad( uRock, swWq / ${f(ROCK_TILE_M)}, swWqx / ${f(ROCK_TILE_M)}, swWqy / ${f(ROCK_TILE_M)} );
#endif
		}
		// Bed colour steps from block to block instead of running as a ruled line.
		float swSy = ( swYp + ( 0.45 * ( swW1.z - 0.4 ) + 1.3 * ( swW4.z - 0.4 ) ) * swSide ) / ${f(STRATA_REPEAT_M)};
		vec2 swSyD = vec2( 0.0, length( vec2( swDPx.y, swDPy.y ) ) / ${f(STRATA_REPEAT_M)} );
		// (thin beds melt together with distance)
		swSyD.y = max( swSyD.y, ${f(1.2 / STRATA_REPEAT_M)} * smoothstep( 250.0, 1400.0, swDist ) );
		swSt = textureGrad( uStrata, vec2( 0.5, swSy ), vec2( 0.0 ), swSyD );
#if SW_Q >= 1
		if ( swSide > 0.02 ) swUp = textureGrad( uStrata, vec2( 0.5, swSy + ${f(0.3 / STRATA_REPEAT_M)} ), vec2( 0.0 ), swSyD ).a - swSt.a;
#endif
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
		// (Not at a flat view: the march crosses a joint in one step there and drew it as a comb.)
		float swPomF = swLayerFade( swFp, 0.05 ) * smoothstep( 0.6, 0.85, swN0.y ) * smoothstep( 0.18, 0.4, swV.y );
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
	vec3 swGSide = vec3( 0.0 );
	float swWc = 0.0;
	float swDust = 0.0;
	if ( swSide > 0.02 ) {
		// Hard beds break into square blocks, soft ones weather round and shallow.
		float swWh = mix( 0.5, 1.0, smoothstep( 0.25, 0.65, swSt.a ) );
		vec2 swWs = swW1.xy * swWh + swW4.xy * mix( 0.45, 0.8, smoothstep( 8.0, 40.0, swDist ) ) * mix( 0.6, 1.0, swWh ) + ( swD1.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)} * 0.8 * swLayerFade( swFp, 0.06 );
		// A hard bed stands proud of the soft one under it and shades it from a high sun.
		swWs.y += clamp( swUp * 1.2, -0.7, 0.7 ) * swLayerFade( swFp, 0.4 );
		swGSide = vec3( swWs.x * ( 1.0 - swFa ), swWs.y, swWs.x * swFa );
		swWc = swSide * max( swW1.w * mix( 0.6, 1.0, swWh ), swW4.w * 0.45 );
		if ( swLit ) swRockSun *= 1.0 - 0.5 * swSide * clamp( swUp * 2.0, 0.0, 1.0 ) * smoothstep( 0.15, 0.6, swL.y ) * swLayerFade( swFp, 0.3 );
		// Blown sand lies on the small ledges: where the relief turns up.
		swDust = swSide * smoothstep( 0.5, 1.5, -swWs.y ) * ( 0.35 + 0.3 * swN40 );
	}
	// Slab layer slopes are physical in its rotated frame: turn them back to world axes.
	vec2 swRs = ( swTy.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)} * swFd1 + swRot( ( swTy2.xy - 0.5 ) * ${f(2 * ROCK_SLOPE_MAX)}, -0.6 ) * swLayerFade( swFp, 0.4 );
	float swRh = mix( swTy.b, 0.5, 1.0 - swFd1 ) * 0.45 + swTy2.b * 0.55;
	swRockCav = max( swTy.a * swFd1, swTy2.a * 0.9 * swLayerFade( swFp, 0.06 ) ) * ( 1.0 - swSide );
	swRockCav = max( swRockCav, 0.75 * swWc );
	vec3 swGTop = vec3( swRs.x, 0.0, swRs.y );
	vec3 swGr = swGTop * swBw.y + swGSide * swSide;
	swNRock = normalize( swN0 - ( swGr - dot( swGr, swN0 ) * swN0 ) );
	// Albedo: pavement in its own palette (bleached beds to varnished red-brown), beds on
	// faces, cavity AO 0.6.
	float swH = mix( swRh, mix( 0.5, swD1.b, swLayerFade( swFp, 0.06 ) ), swSide );
	float swBlk = swSide * ( 0.6 * swW1.z + 0.4 * swW4.z - 0.4 );
	vec3 swPave = mix( ${lin('#9A5E40')}, ${lin('#C9A983')}, smoothstep( -0.4, 1.4, swN170 + ( swTy2.b - 0.6 ) * 0.8 + 0.6 * swN40 ) );
	swPave = mix( swPave, ${lin('#8E4B33')}, smoothstep( 0.2, 0.8, swTy2.a + 0.4 * swN40 ) * 0.5 );
	swPave = mix( swPave, ${lin('#573A2E')}, smoothstep( 0.4, 0.8, swN40 * 0.7 + ( 0.6 - swTy2.b ) * 0.9 ) * 0.55 );
	// Pavement vs bed colour from the blurred slope: terraced cliffs never show the mesh.
	vec3 swBed = mix( swSt.rgb, swPave, smoothstep( 0.62, 0.9, swNyB ) );
	swRockCol = swBed * ( 0.82 + 0.36 * swH ) * ( 1.0 - 0.6 * swRockCav );
	// Each block has its own value and a little of its own hue.
	swRockCol *= ( 1.0 + 0.08 * swN40 ) * ( 1.0 + 0.5 * swBlk * vec3( 1.0, 0.92, 0.8 ) );
	if ( swN0.y < 0.6 && swSide > 0.02 ) {
		// Weathering streaks run down the face: narrow dark varnish in patches, pale leached lines
		// between them (the macro tile's streak channel stood on end, filtered like any layer).
		const vec2 swVk = vec2( 1.0 / 95.0, 1.0 / 43.0 );
		vec4 swVt4 = textureGrad( uMacro, swWq.yx * swVk + 0.1, swWqx.yx * swVk, swWqy.yx * swVk );
		float swVp = smoothstep( 0.42, 0.66, swVt4.b ) * ( 1.0 - smoothstep( 0.3, 0.6, swN0.y ) );
		swRockCol = mix( swRockCol, ${lin('#573A2E')} * 1.1, 0.5 * swVp * smoothstep( 0.5, 0.78, swVt4.a ) );
		swRockCol *= 1.0 + 0.1 * ( 1.0 - swVp ) * smoothstep( 0.45, 0.2, swVt4.a );
	}
	swRockCol = mix( swRockCol, swSand * 0.92, swDust * ( 1.0 - 0.6 * swDark ) );
	// Ashen Stair basalt caps (#4A4541, not black), strongest on up-facing surfaces.
	swRockCol = mix( swRockCol, ${lin('#4A4541')} * ( 0.8 + 0.5 * swH ) * ( 1.0 - 0.4 * swRockCav ), swDark * ( 0.55 + 0.45 * smoothstep( 0.5, 0.9, swN0.y ) ) );
	// Sand drifted into hollows and onto ledges, thicker toward the sand edge. Driven by the
	// smoothed slope and world noise, never by single texels.
	// Sand fills the open joints and the lowest slabs; most slab tops stay bare.
	float swHollow = ( 0.6 - swTy2.b ) * 0.5 + swTy2.a * 0.5 + swTy.a * 0.45 * swFd1 + ( 1.0 - swRock ) * 0.9 + swN40 * 0.15;
	swAccum = smoothstep( 0.72, 0.9, swNyM ) * smoothstep( 0.42, 0.6, swHollow );
	swAccum = max( swAccum, smoothstep( 0.82, 0.97, swNyM ) * 0.25 * ( 0.5 + 0.5 * swN40 ) );
	// Open joints are filled most of the way everywhere, up to the wall: on a bare floor a single
	// dark one read as a stray shadow line.
	swAccum = max( swAccum, 0.65 * smoothstep( 0.5, 0.72, swNyM ) * smoothstep( 0.3, 0.7, swTy2.a ) );
	// v2-join: beyond the pavement mesh the joints are too fine to hold sand, so a bare sloping
	// slab read as one smooth striped sheet: drift lies on it in patches tens of metres wide.
	swAccum = max( swAccum, 0.92 * smoothstep( 0.72, 0.88, swNyM ) * smoothstep( 0.02, 0.3, 0.75 * swN40 + 0.35 * swN170 ) * smoothstep( 90.0, 220.0, swDist ) );
	swNRock = normalize( mix( swNRock, swNSand, swAccum ) );
	swNRock = normalize( swNRock + vec3( -swPebSlope.x, 0.0, -swPebSlope.y ) * smoothstep( 0.5, 0.8, swN0.y ) );
}
#endif

vec3 swAlb = mix( swSand, swSaltCol, swSalt );
// (Ashen basalt: drifted sand on the ledges is mixed with dark grit, so far ledges do not
// flash white ticks against the dark risers.)
vec3 swRockFinal = mix( swRockCol, swSand * mix( 0.97, 0.72, swDark ), swAccum );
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
#if SW_Q >= 1
// T7: a sheen toward a low sun on the smooth crust between blisters.
swRough = mix( swRough, mix( 0.6, 0.38, smoothstep( 0.3, 0.7, swSaltBl ) ), swSalt * smoothstep( 0.3, 0.8, vSwSurf.y ) );
#endif
swRough = mix( swRough, 0.85, swRock * ( 1.0 - swAccum ) );
swRough = mix( swRough, 0.95, swGrav );
swRough = mix( swRough, 0.6, swDamp );
swRough = mix( swRough, 0.65, swDewK );
swRough = mix( swRough, 0.9, swSlip );
swRough = mix( swRough, 0.3, swWet );
// Cavity on the ambient: ripple troughs, rock joints.
float swCav = mix( 1.0, 0.85 + 0.3 * swR1.b, swF1 * swRip * 0.8 ) * mix( 1.0, 0.9 + 0.2 * swR2.b, swF2 * swRip * 0.6 ) * mix( 1.0, 1.0 - 0.6 * swRockCav, swRock * ( 1.0 - swAccum ) );

// Sun factor: far terrain self-shadow, ripple trough and rock self-shadow, pebble shadows.
// v2-terrain K4: cumulus shadows. The point is projected along the sun onto the cloud plane
// (2 km) and the dome's cumulus density is read there (High+, lit pixels only; Medium's
// budget went to the grain and the cumulus themselves).
float swCloudSh = 1.0;
#if SW_Q >= 2
if ( uSwCloudK.y > 0.01 && swLit ) {
	vec2 swCx = swP.xz + swL.xz / max( swL.y, 0.12 ) * ( 2000.0 - swP.y );
	vec2 swCuv = swCx * ( 0.16 / 2000.0 ) + uSwCloudOff.zw * 0.8 + vec2( 0.31, 0.47 );
	float swCw = texture2D( uSwCloud, swCuv ).g;
	float swCc = texture2D( uSwCloud, swCuv * 0.29 + vec2( 0.61, 0.13 ) ).a;
	float swThr = 0.97 - 0.9 * uSwCloudK.x;
	swCloudSh = 1.0 - 0.6 * uSwCloudK.y * smoothstep( swThr - 0.03, swThr + 0.09, swCw * ( 0.35 + 0.9 * swCc ) );
}
#endif
// v3: a flank turned away from the sun gets none, however its ripples lean: their tops lit up as
// orange scales with a hard edge where the trough march stops (swNdl0 -0.05).
float swFacing = smoothstep( -0.05, 0.07, swNdl0 );
float swSunFactor = swFacing * swCloudSh * swTs * mix( 1.0, swTrough, swSunUp ) * ( 1.0 - 0.85 * swPebShadow ) * mix( 1.0, swRockSun, swRock * ( 1.0 - swAccum ) );
// Debug views (uSwDebug, see docs/notes/sand.md): 1 wet, 2 rock, 3 slip, 4 far shadow,
// 5 crest, 6 concave, 7 steep blend.
if ( uSwDebug > 0.5 ) {
	int swDm = int( uSwDebug + 0.5 );
	float swDv = swDm == 1 ? max( swWet, swDamp * 0.5 ) : swDm == 2 ? swRock : swDm == 3 ? swSlip : swDm == 4 ? swTs : swDm == 5 ? swCrest : swDm == 6 ? swConcave : swDm == 8 ? swGate : swDm == 9 ? swLook.y : swDm == 10 ? swLook.z : swDm == 11 ? swGrav : swDm == 14 ? vSwLook2.x : swDm == 15 ? vSwLook2.y : swDm == 16 ? clamp( ( swN0.y - 0.75 ) * 4.0, 0.0, 1.0 ) : swDm == 17 ? swFootK : swSteep;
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
	// v2-terrain S2: soft terminator. Wrapped diffuse (w = 0.10, normalised) and the band
	// N.L -0.10..0.20 tinted warm at strength 0.5: the edge of every self-shaded slope gets a
	// narrow warm fringe instead of a cut. Cast shadow still multiplies in full (swSunFactor).
	float swWrap = clamp( ( swNdl + 0.10 ) / 1.10, 0.0, 1.0 ) - clamp( swNdl, 0.0, 1.0 );
	float swBand = smoothstep( -0.10, 0.0, swNdl ) * ( 1.0 - smoothstep( 0.05, 0.20, swNdl ) );
	vec3 swTint = mix( vec3( 1.0 ), vec3( 1.0, 0.84, 0.66 ), 0.5 * swBand );
	reflectedLight.directDiffuse += directLight.color * ( swWrap * swTint + max( swNdl, 0.0 ) * ( swTint - 1.0 ) ) * BRDF_Lambert( diffuseColor.rgb ) * swSandW;
#if SW_Q >= 1
	// Glitter: grain facets catching the sun, near the camera only, lit pixels only.
	if ( swLit && swNdl > 0.0 && swFp < 0.03 && swDist < 25.0 ) {
		vec3 swLW = ( vec4( directLight.direction, 0.0 ) * viewMatrix ).xyz;
		vec3 swHW = normalize( swLW + swV );
		float swGl = 3.0 * swGlitter( swP, swNW, swHW, 0.006, swFp, 0.12 );
#if SW_Q >= 2
		swGl += 1.5 * swGlitter( swP + 0.37, swNW, swHW, 0.03, swFp, 0.2 );
#endif
		swGl *= ( 1.0 - swRock ) * ( 1.0 - swWet ) * ( 1.0 - swPeb ) * ( 1.0 - swGrav ) * ( 1.0 - smoothstep( 15.0, 25.0, swDist ) );
		// v2-terrain S3: warm white, never tinted by the key (no red or orange dots), and clamped
		// under the bloom threshold (1.5 / exposure in post.js).
		float swKeyL = dot( directLight.color, vec3( 0.2126, 0.7152, 0.0722 ) );
		swGl = min( swGl * mix( 1.0, 0.5, swSalt ), 1.4 / max( uSwExposure * swKeyL, 1e-3 ) );
		reflectedLight.directSpecular += swKeyL * vec3( 1.0, 0.97, 0.90 ) * swGl;
	}
#endif
}
#endif
// v2-terrain S2: bounce from sunlit sand. Faces turned away from the sky and faces low in a
// corridor see lit slopes; shadows beside a lit face go warm and lighter toward the foot,
// shadows open to the sky stay blue. At most +4% on a fully lit pixel.
{
	float swBn = 0.5 * ( 1.0 - clamp( swN0.y, 0.0, 1.0 ) ) + 0.35 * swLook.y;
	// v3: under a low sun the shade on open flanks went ash grey (blue sky on tan sand). The lit
	// sand around it and the glowing horizon give it warm light too: a little lighter and browner.
	swBn += 0.5 * swSunUp * smoothstep( 0.45, 0.14, uSunDirW.y );
	float swBs = 0.4 + 0.6 * ( 1.0 - swTs * swSunUp );
	vec3 swEb = uBounceCol * swBn * swBs * ( 1.0 - swRock * ( 1.0 - swAccum ) ) * ( 1.0 - swSalt );
	reflectedLight.indirectDiffuse += swEb * BRDF_Lambert( diffuseColor.rgb ) * mix( 1.0, 0.1, swTs * swSunUp * clamp( swNdl0 * 3.0, 0.0, 1.0 ) );
}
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
// T3: lower halves and corridors of tall dunes see less sky than their crests.
reflectedLight.indirectDiffuse *= 1.0 - 0.18 * clamp( 1.0 - 2.0 * swLook.z, 0.0, 1.0 );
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

let flatCloudTex = null;
/** 1x1 empty cloud texture until the sky's tile is baked. */
function flatCloud() {
  if (!flatCloudTex) {
    flatCloudTex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
    flatCloudTex.needsUpdate = true;
  }
  return flatCloudTex;
}

let flatWallTex = null;
/** 1x1 smooth wall (no slope, no cavity). */
function flatWall() {
  if (!flatWallTex) {
    flatWallTex = new THREE.DataTexture(new Uint8Array([128, 128, 102, 0]), 1, 1);
    flatWallTex.needsUpdate = true;
  }
  return flatWallTex;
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
    /** Cliff relief tile: flat until the rock system has baked it (terrain.js binds it). */
    uWall: { value: flatWall() },
    uWindDir: { value: new THREE.Vector2(PREVAILING_WIND.x, PREVAILING_WIND.z) },
    uWind: { value: new THREE.Vector4(PREVAILING_WIND.x, PREVAILING_WIND.z, 0.4, 0) },
    uWakePoints: { value: Array.from({ length: WAKE_POINT_COUNT }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uRippleAmount: { value: 1 },
    uSwDebug: { value: 0 },
    uSandComp: { value: opts.sandComp ?? 0 },
    uBounceCol: { value: new THREE.Color(0, 0, 0) },
    uDew: { value: 0 },
    uSwExposure: { value: 1.2 },
    uSwCloud: { value: flatCloud() },
    uSwCloudOff: { value: new THREE.Vector4() },
    uSwCloudK: { value: new THREE.Vector2(0.3, 0) },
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
    m.customProgramCacheKey = () => `sandwake-terrain-10-q${tier}`;
    materials.add(m);
    return m;
  }

  /**
   * Interface I2: the terrain's sand look on a prop mesh (banked sand, mounds, tails). The
   * mesh's own normals replace the tile detail texture; geometry needs position and normal.
   * All prop materials share one program (SW_PROP define); `uPropSurf`, `uPropLook` and
   * `uPropNoise` are per material. Pass `x, z` (or call `m.userData.placeAt(x, z)` later) to
   * take the floor, height-on-dune, gravel and tone of the ground at that point; explicit
   * `red / dark / salt` override the ground's values.
   * @param {{ red?: number, dark?: number, salt?: number, x?: number, z?: number }} [o]
   */
  function makePropMaterial(o = {}) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    m.name = 'sandwake-terrain-prop';
    m.defines = { SW_Q: tier, SW_PROP: 1 };
    // aSurf layout: (rock, salt, red, dark); rock 0 (pure sand).
    const tileUniforms = {
      uTileDetail: { value: flat },
      uTileRect: { value: new THREE.Vector4(0, 0.5, 0, 0) },
      uPropSurf: { value: new THREE.Vector4(0, o.salt ?? 0, o.red ?? 0, o.dark ?? 0) },
      uPropLook: { value: new THREE.Vector4(0, 0, 0.5, 0) },
      uPropNoise: { value: new THREE.Vector2(0.5, 0.5) },
      uPropLook2: { value: new THREE.Vector4(0, 0.5, 0, 0) },
    };
    const pl = createPropLook();
    /** Take the ground look at world (x, z). */
    m.userData.placeAt = (x, z) => {
      sampleLook(x, z, pl);
      tileUniforms.uPropLook.value.fromArray(pl.look);
      tileUniforms.uPropNoise.value.fromArray(pl.noise);
      tileUniforms.uPropLook2.value.fromArray(pl.look2);
      tileUniforms.uPropSurf.value.set(0, o.salt ?? pl.surf[1], o.red ?? pl.surf[2], o.dark ?? pl.surf[3]);
    };
    if (Number.isFinite(o.x) && Number.isFinite(o.z)) m.userData.placeAt(o.x, o.z);
    m.userData.tileUniforms = tileUniforms;
    m.onBeforeCompile = (shader) => {
      onBeforeCompile(shader, tileUniforms);
      m.userData.shader = shader;
    };
    m.customProgramCacheKey = () => `sandwake-terrain-prop-10-q${tier}`;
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
    /** Interface I2 (see makePropMaterial). */
    createSandPropMaterial: makePropMaterial,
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
