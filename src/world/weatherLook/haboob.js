/**
 * The front (spec item 1): one towering, rolling mass of dust.
 *
 * - A density field in front coordinates (u along the front, x = height / H(u), d upwind of the
 *   nose line): a foot held back by surface drag, a face leaning back with height, lobes and
 *   clefts, a smooth dense base and a cauliflower crown eroded by inverted Worley billows.
 * - A small wall-space bake (RGBA8: sun, ambient, depth, alpha) ray-marched a vertical strip per
 *   frame, light marched toward the sun through the same field: real self-shadowed creases.
 * - One shell placed on the face. Its columns are spread by azimuth from the player, so the wall
 *   runs to the horizon on both sides whichever way the camera turns and never ends in the
 *   frame; what lies beyond the far plane is drawn at the far plane, behind all land. Far away
 *   the lobes are geometry (pushed back by the baked depth); close up the shell is the smooth
 *   face. The relief is shading: the billow field the bake marched, and finer octaves of it
 *   down to a metre close up, each read with its own gradient so the surface turns to and from
 *   the sun (lit heads, cool creases that follow the shapes).
 *
 * Every analytic term is periodic in 2560 m along the front and every noise scale divides it, so
 * the bake wraps without a seam. The front is perpendicular to the prevailing wind.
 * @module world/weatherLook/haboob
 */
import * as THREE from 'three';
import { makeLookMaterial, DK } from './dustKit.js';
import { fogUniforms } from '../sky.js';
import { FIELD_W, FIELD_P } from './gustField.js';
import { H0 } from './stormLight.js';

/**
 * Front constants: height, farthest drawn point along the front (m), bake period along the
 * front (m), bow, bake depth range (m) and the azimuth (rad) of the last shell column.
 */
export const FRONT = Object.freeze({ H0, HALF: 40000, PERIOD: 2560, BOW: 0.000001, DEPTH: 400, AZ: 1.54 });
/** Ground samples along the front, evenly spread over the shell's columns. */
const WG_N = 97;

/**
 * Metres along the front (from the player's own position on it) of the shell column at
 * `t` in -1..1, for a front `span` metres away: columns are evenly spread in azimuth.
 * @param {number} t
 * @param {number} span front distance, floored at 300 m
 */
export function columnU(t, span) {
  const u = Math.max(span, 300) * Math.tan(t * FRONT.AZ);
  return Math.max(-FRONT.HALF, Math.min(FRONT.HALF, u));
}

const fract = (v) => v - Math.floor(v);
const hash1 = (i) => fract(Math.sin(i * 12.9898 + 4.1414) * 43758.5453);
/** Periodic 1D value noise: `cells` lattice cells per FRONT.PERIOD. */
export function n1p(u, cells) {
  const x = (u / FRONT.PERIOD) * cells;
  const i = Math.floor(x);
  const f = x - i;
  const t = f * f * (3 - 2 * f);
  const a = hash1(((i % cells) + cells) % cells + cells * 7);
  const b = hash1((((i + 1) % cells) + cells) % cells + cells * 7);
  return a + (b - a) * t;
}
const ridged1 = (u, cells) => {
  const n = 1 - Math.abs(2 * n1p(u, cells) - 1);
  return n * n;
};

/** Front height (m) at u: a level top with long swells, H0 +-6% (the heads are in the bake). */
export const frontH = (u) => FRONT.H0 * (0.94 + 0.08 * n1p(u, 3) + 0.04 * n1p(u, 7));

/**
 * Face offset (m upwind of the nose line) at u and normalised height x: foot held back below
 * x = 0.14, leaning back with height above it, cut into lobes and clefts.
 * @param {number} u
 * @param {number} x
 * @param {boolean} [lobes=true]
 */
export function frontFace(u, x, lobes = true) {
  const H = frontH(u);
  const base = H * (x < 0.14 ? 0.6 * (0.14 - x) : 0.9 * (x - 0.14) * (x - 0.14));
  if (!lobes) return base;
  const k = Math.min(1, Math.max(0, (x - 0.02) / 0.23));
  const amp = k * k * (3 - 2 * k) * (1 - 0.5 * x);
  return base - amp * (ridged1(u, 6) * 55 + ridged1(u, 15) * 16);
}

const FRONT_GLSL = /* glsl */ `
float hfHash( float i ) { return fract( sin( i * 12.9898 + 4.1414 ) * 43758.5453 ); }
float hfN1( float u, float cells ) {
	float x = u / ${FRONT.PERIOD.toFixed(1)} * cells;
	float i = floor( x );
	float f = x - i;
	float t = f * f * ( 3.0 - 2.0 * f );
	float a = hfHash( mod( i, cells ) + cells * 7.0 );
	float b = hfHash( mod( i + 1.0, cells ) + cells * 7.0 );
	return mix( a, b, t );
}
float hfRidged( float u, float cells ) { float n = 1.0 - abs( 2.0 * hfN1( u, cells ) - 1.0 ); return n * n; }
// Periodic along the front (cells per period), free in height: rounded billows in rows.
float hfN2( float u, float y, float cells ) {
	float x = u / ${FRONT.PERIOD.toFixed(1)} * cells;
	vec2 i = floor( vec2( x, y ) );
	vec2 f = vec2( x, y ) - i;
	vec2 t = f * f * ( 3.0 - 2.0 * f );
	float i0 = mod( i.x, cells );
	float i1 = mod( i.x + 1.0, cells );
	float a = hfHash( i0 + i.y * 157.0 + cells * 3.0 );
	float b = hfHash( i1 + i.y * 157.0 + cells * 3.0 );
	float c = hfHash( i0 + ( i.y + 1.0 ) * 157.0 + cells * 3.0 );
	float d = hfHash( i1 + ( i.y + 1.0 ) * 157.0 + cells * 3.0 );
	return mix( mix( a, b, t.x ), mix( c, d, t.x ), t.y );
}
float frontH( float u ) { return ${FRONT.H0.toFixed(1)} * ( 0.94 + 0.08 * hfN1( u, 3.0 ) + 0.04 * hfN1( u, 7.0 ) ); }
float frontFace( float u, float x, float H ) {
	float base = H * ( x < 0.14 ? 0.6 * ( 0.14 - x ) : 0.9 * ( x - 0.14 ) * ( x - 0.14 ) );
	float amp = smoothstep( 0.02, 0.25, x ) * ( 1.0 - 0.5 * x );
	float h = x * H;
	// Shallow clefts along the front (deep ones read as a fluted cliff), then rounded billows
	// stacked up the face: the relief is in bulges that differ row by row, not in vertical folds.
	// The clefts wander sideways as they climb: a cleft that ran straight up 600 m would cast
	// one long shadow under a low sun and the wall would read as drapery.
	float uc = u + ( hfN2( u, h / 170.0, 9.0 ) - 0.5 ) * 300.0;
	float lobes = hfRidged( uc, 6.0 ) * 55.0 + hfRidged( uc, 15.0 ) * 16.0;
	float rows = ( hfN2( u, h / 230.0, 11.0 ) - 0.5 ) * 190.0 + ( hfN2( u + 37.0, h / 95.0, 27.0 ) - 0.5 ) * 85.0;
	return base - amp * lobes - smoothstep( 0.04, 0.3, x ) * rows;
}
`;

const BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = position.xy * 0.5 + 0.5;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const BAKE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform highp sampler3D uVolTex;
uniform vec3 uLw;        // light direction in wall coords (u, h, d)
uniform vec3 uFlowW;     // coarse phase, fine phase, warp amplitude
varying vec2 vUv;
${FRONT_GLSL}
float sat( float v ) { return clamp( v, 0.0, 1.0 ); }
float density( float u, float h, float d ) {
	float H = frontH( u );
	float x = h / H;
	float fc = frontFace( u, x, H );
	float hull = sat( ( d - fc ) / 60.0 ) * sat( ( fc + 320.0 - d ) / 80.0 ) * sat( ( 1.13 - x ) / 0.06 ) * sat( ( x + 0.05 ) / 0.05 );
	if ( hull <= 0.0 ) return 0.0;
	vec3 q = vec3( u, 0.8 * h, d );
	float g = textureLod( uVolTex, q / 640.0, 0.0 ).g - 0.5;
	q += vec3( 1.0, 0.6, -0.8 ) * g * uFlowW.z;
	float bc = textureLod( uVolTex, ( q - vec3( 0.0, uFlowW.x, uFlowW.x ) ) / 256.0, 0.0 ).r;
	float billow = 0.65 * bc + 0.35 * textureLod( uVolTex, ( q - vec3( 0.0, uFlowW.y, uFlowW.y ) ) / 85.3333, 0.0 ).r;
	// The top is the heads of the big billows, each at its own height: never a level edge.
	hull *= sat( ( 0.87 + 0.25 * bc - x ) / 0.09 );
	if ( hull <= 0.0 ) return 0.0;
	float erode = mix( 0.15, 0.75, smoothstep( 0.1, 0.9, x ) );
	return sat( ( hull - erode * ( 1.0 - billow ) ) / ( 1.0 - erode ) ) * mix( 1.6, 0.8, sat( x ) );
}
void main() {
	float u = vUv.x * ${FRONT.PERIOD.toFixed(1)};
	float x = vUv.y * 1.15;
	float H = frontH( u );
	float h = x * H;
	float fc = frontFace( u, x, H );
	// Fixed per-texel jitter (never animated) hides the step banding.
	float j = fract( sin( dot( vUv, vec2( 91.7, 37.3 ) ) ) * 17431.3 );
	float d0 = fc - 70.0;
	float d = d0 + j * 24.0;
	float T = 1.0;
	float sun = 0.0;
	float amb = 0.0;
	float dep = 0.0;
	const float DS = 24.0;
	for ( int i = 0; i < STEPS; i++ ) {
		float rho = density( u, h, d );
		if ( rho > 0.002 ) {
#if TAPS >= 2
			float l = density( u + uLw.x * 25.0, h + uLw.y * 25.0, d + uLw.z * 25.0 ) + 2.0 * density( u + uLw.x * 75.0, h + uLw.y * 75.0, d + uLw.z * 75.0 );
			float tS = exp( -0.8 * l );
#else
			float l = 3.0 * density( u + uLw.x * 60.0, h + uLw.y * 60.0, d + uLw.z * 60.0 );
			float tS = exp( -0.8 * l );
#endif
			float a = 1.0 - exp( -0.03 * rho * DS );
			float w = T * a;
			sun += w * tS * ( 1.0 - exp( -3.0 * rho ) );
			// Light scattered round inside bright dust: the base is dimmer, never sooty.
			amb += w * mix( 0.62, 1.0, sat( x * 1.4 ) );
			dep += w * ( d - d0 );
			T *= 1.0 - a;
			if ( T < 0.03 ) break;
		}
		d += DS;
	}
	float A = 1.0 - T;
	float inv = 1.0 / max( A, 1e-3 );
	gl_FragColor = vec4( sat( sun * inv ), sat( amb * inv ), sat( dep * inv / ${FRONT.DEPTH.toFixed(1)} ), A );
}
`;

const SHELL_VERT = /* glsl */ `
uniform sampler2D uBake;
uniform float uPlayerU;   // player r (field crosswind coordinate)
uniform float uFrontS;    // nose line s (field downwind coordinate)
uniform float uSpan;      // front distance, floored: columns are spread by azimuth from the player
uniform float uGrow;      // height scale while the wall first rises out of the horizon haze
uniform float uWG[ ${WG_N} ];
uniform float uRelief;    // 1 far .. 0 close: lobes as geometry only while they read as relief
varying vec3 vWall;       // world u, x, height above ground
varying float vLocal;
varying vec3 vWorldP;
#include <fog_pars_vertex>
${FRONT_GLSL}
void main() {
	float t = position.x;
	float uL = clamp( uSpan * tan( t * ${FRONT.AZ.toFixed(4)} ), -${FRONT.HALF.toFixed(1)}, ${FRONT.HALF.toFixed(1)} );
	float uW = uPlayerU + uL;
	float x = position.y;
	float H = frontH( uW );
	float fc = frontFace( uW, x, H );
	vec2 W = vec2( ${FIELD_W.x.toFixed(6)}, ${FIELD_W.z.toFixed(6)} );
	vec2 P = vec2( ${FIELD_P.x.toFixed(6)}, ${FIELD_P.z.toFixed(6)} );
	vec4 b = textureLod( uBake, vec2( uW / ${FRONT.PERIOD.toFixed(1)}, clamp( x, 0.0, 1.15 ) / 1.15 ), 0.0 );
	float bow = ${FRONT.BOW} * uL * uL;
	// Baked lobes as geometry only at a distance: close up they would fold over each other, and
	// far along the front the columns are too wide to carry them (slivers).
	float camD = length( ( W * ( uFrontS - fc - bow ) + P * uW ) - cameraPosition.xz );
	// ... and not in the crown, where the bake is thin and its depth is noise (needles).
	float relief = uRelief * smoothstep( 350.0, 750.0, camD ) * ( 1.0 - smoothstep( 2600.0, 5200.0, camD ) ) * ( 1.0 - smoothstep( 0.6, 0.85, x ) );
	float dv = fc - 70.0 + mix( 70.0, b.b * ${FRONT.DEPTH.toFixed(1)} * 0.7, smoothstep( 0.5, 0.9, b.a ) * relief );
	float s = uFrontS - dv - bow;
	float gi = clamp( ( t * 0.5 + 0.5 ) * ${(WG_N - 1).toFixed(1)}, 0.0, ${(WG_N - 1.001).toFixed(3)} );
	int g0 = int( floor( gi ) );
	float g = mix( uWG[ g0 ], uWG[ g0 + 1 ], gi - float( g0 ) );
	vec2 xz = W * s + P * uW;
	vec3 wp = vec3( xz.x, g + x * H * uGrow, xz.y );
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	// Beyond the far plane the wall is drawn at the far plane (behind all land), not clipped.
	if ( gl_Position.w > 0.0 ) gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99995 );
	vWall = vec3( uW, x, x * H * uGrow );
	vLocal = uL;
	vWorldP = wp;
	#include <fog_vertex>
}
`;

const SHELL_FRAG = /* glsl */ `
uniform sampler2D uBake;
uniform float uAlpha;     // approach and passing fade
uniform vec3 uAirAway;    // storm air away from the sun
uniform vec3 uAirSun;     // storm air toward the sun
uniform vec3 uFlowW;
uniform vec3 uLw;         // light direction in wall coords (u, h, d)
varying vec3 vWall;
varying float vLocal;
varying vec3 vWorldP;
#include <fog_pars_fragment>
float satf( float v ) { return clamp( v, 0.0, 1.0 ); }
#if EROSION >= 1
// One billow octave of period P at wall point q: x = density, yz = slope of the bulged surface
// along the front and up the face (from the gradient baked beside the density).
vec3 billowOct( vec3 q, float P ) {
	vec4 t = textureLod( uVolTex, q / P, 0.0 );
	return vec3( t.r, ( t.b - 0.502 ) * 3.1, ( t.a - 0.502 ) * 2.5 );
}
#endif
void main() {
	float x = vWall.y;
	vec3 toP = vWorldP - cameraPosition;
	float camDist = length( toP );
	vec3 rd = toP / camDist;
	// Within about 100 m the shell is the storm air itself.
	float nearF = 1.0 - smoothstep( 25.0, 110.0, camDist );
	vec4 b = texture( uBake, vec2( vWall.x / ${FRONT.PERIOD.toFixed(1)}, clamp( x, 0.0, 1.15 ) / 1.15 ) );
	float a = b.a;
	vec2 buv = vec2( vWall.x / ${FRONT.PERIOD.toFixed(1)}, clamp( x, 0.0, 1.15 ) / 1.15 );
	// Broad shapes: the slope of the baked depth (lobes, rows of bulges), 48 m apart, where the
	// bake is solid enough for its depth to mean anything.
	vec2 dT = vec2( 24.0 / ${FRONT.PERIOD.toFixed(1)}, 24.0 / ${(FRONT.H0 * 1.15).toFixed(1)} );
	float solidK = smoothstep( 0.6, 0.97, b.a ) * ( 1.0 - smoothstep( 0.72, 0.92, x ) ) * ${(FRONT.DEPTH / 48).toFixed(4)} * 0.85;
	vec2 slope = -solidK * vec2(
		texture( uBake, buv + vec2( dT.x, 0.0 ) ).b - texture( uBake, buv - vec2( dT.x, 0.0 ) ).b,
		texture( uBake, buv + vec2( 0.0, dT.y ) ).b - texture( uBake, buv - vec2( 0.0, dT.y ) ).b );
	float cav = 0.0;            // + on a bulge, - in a crease
	float foot = 0.5;
#if EROSION >= 1
	// The same warp and flow as the bake, so the relief sits on the baked shapes.
	vec3 q = vec3( vWall.x, vWall.z * 0.8, b.b * ${FRONT.DEPTH.toFixed(1)} );
	q += vec3( 1.0, 0.6, -0.8 ) * ( textureLod( uVolTex, q / 640.0, 0.0 ).g - 0.5 ) * uFlowW.z;
	vec3 fa = vec3( 0.0, uFlowW.x, uFlowW.x );
	vec3 fb = vec3( 0.0, uFlowW.y, uFlowW.y );
	// Each octave fades out before its finest bumps fall under a pixel or two (a 3D texture has
	// no mip chain: an octave left on at a distance is the hair and the shimmer).
	float wA = 1.0 - smoothstep( 3000.0, 5000.0, camDist );
	float wB = 1.0 - smoothstep( 1000.0, 1700.0, camDist );
	float eB = 0.5;
	if ( wA > 0.0 ) {
		vec3 o = billowOct( q - fa, 256.0 );
		slope += 0.65 * wA * o.yz;
		cav += 0.65 * wA * ( o.x - 0.5 );
		foot = mix( 0.5, o.x, wA );
	}
	if ( wB > 0.0 ) {
		vec3 o = billowOct( q - fb, 85.3333 );
		slope += 0.5 * wB * o.yz;
		cav += 0.35 * wB * ( o.x - 0.5 );
		eB = mix( 0.5, o.x, wB );
	}
	float fine = 0.0;
#if EROSION >= 2
	float wC = 1.0 - smoothstep( 340.0, 570.0, camDist );
	float wD = 1.0 - smoothstep( 130.0, 210.0, camDist );
	if ( wC > 0.0 ) {
		vec3 o = billowOct( q - fb, 28.4444 );
		slope += 0.4 * wC * o.yz;
		cav += 0.25 * wC * ( o.x - 0.5 );
		fine = wC * ( o.x - 0.5 );
	}
	if ( wD > 0.0 ) {
		vec3 o = billowOct( q - fb * 0.5, 10.6667 );
		slope += 0.3 * wD * o.yz;
		cav += 0.15 * wD * ( o.x - 0.5 );
	}
#endif
	// Crown: rounded heads of the 20 m billows cut the silhouette; the fine octave only frets it.
	float eAmt = mix( 0.03, 0.24, smoothstep( 0.2, 1.0, x ) );
	a = smoothstep( 0.08, max( 0.52 - 0.2 * x, 0.3 ), a - eAmt * ( 1.0 - eB ) + 0.5 * eAmt + 0.08 * fine );
#else
	a = smoothstep( 0.04, 0.45, a );
#endif
	a = mix( a, smoothstep( 0.02, 0.3, b.a ), nearF );
	// Far along the front the wall is lost in the haze long before the geometry ends.
	a *= 1.0 - smoothstep( ${(FRONT.HALF * 0.6).toFixed(1)}, ${FRONT.HALF.toFixed(1)}, abs( vLocal ) );
	// The foot is dust lifting off the ground, not a wall standing on a line.
	a *= smoothstep( -5.0, 16.0, vWall.z + 16.0 * ( foot - 0.5 ) );
	a *= uAlpha;
	if ( a < 0.003 ) discard;
	float mu = dot( rd, uKeyDir );
	// Base a little dimmer and redder than the crown.
	vec3 alb = uDustAlb * mix( vec3( 0.86, 0.82, 0.78 ), vec3( 1.0 ), smoothstep( 0.0, 0.6, x ) );
	// Sun: the baked self-shadow (broad shapes), then the billowed surface turned to or from the
	// light (creases follow the shapes). Light scattered round inside bright dust keeps a
	// shadowed side from going to soot.
	vec3 n = normalize( vec3( -slope.x, 0.22 - slope.y, -1.0 ) );
	float lit = clamp( 0.42 + 0.72 * dot( n, uLw ), 0.1, 1.15 );
	// Sunlight scattered round inside the dust: a floor wherever the wall faces the sun at all
	// (most under the nose, where the bright ground throws it back up), none when it is backlit.
	float facing = smoothstep( -0.3, 0.3, -uLw.z );
	float sunT = mix( mix( 0.34, 0.2, smoothstep( 0.0, 0.3, x ) ) * facing, 1.0, b.r * lit );
	float crease = smoothstep( 0.0, 1.0, 0.3 - 1.2 * cav );
	// Ambient: warm bounce low, sky higher, more of it on a face turned up to the sky; the folds
	// get less, and a little cooler.
	vec3 amb = mix( uGroundAmb, uSkyAmb, clamp( 0.2 + 0.4 * satf( x ) + 0.3 * n.y, 0.0, 1.0 ) );
	amb = mix( amb, uSkyAmb * 0.9, 0.15 * crease ) * ( 1.0 - 0.12 * crease ) * ( 0.85 + 0.3 * n.y );
	vec3 col = alb * ( uKeyCol * sunT * ( 0.75 + 0.5 * hg( mu, 0.6 ) ) + amb * b.g ) * 0.3183;
	// Thin backlit rim where the edge lets the sun through.
	col += alb * uKeyCol * 0.3183 * 0.4 * hg( mu, 0.7 ) * ( 1.0 - b.a ) * b.r;
	vec3 air = mix( uAirAway, uAirSun, pow( satf( mu * 0.5 + 0.5 ), 6.0 ) );
	col = mix( col, air, nearF );
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/**
 * Shell grid: `nx` columns by `ny` rows, position = (t in -1..1, x in -0.08..1.15, 0). Columns
 * are indexed from both ends toward the middle, so the nearer part of the wall is always drawn
 * over the farther part when the camera looks along it (no depth is written).
 */
function shellGeometry(nx, ny) {
  const pos = new Float32Array((nx + 1) * (ny + 1) * 3);
  let k = 0;
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      pos[k++] = -1 + (2 * i) / nx;
      pos[k++] = -0.08 + (1.23 * j) / ny;
      pos[k++] = 0;
    }
  const cols = [];
  for (let i = 0; i < nx; i++) cols.push(i);
  cols.sort((p, q) => Math.abs(q + 0.5 - nx / 2) - Math.abs(p + 0.5 - nx / 2));
  const idx = new Uint32Array(nx * ny * 6);
  k = 0;
  for (const i of cols)
    for (let j = ny - 1; j >= 0; j--) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + nx + 1;
      const d = c + 1;
      idx[k++] = a;
      idx[k++] = b;
      idx[k++] = d;
      idx[k++] = a;
      idx[k++] = d;
      idx[k++] = c;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return g;
}

/**
 * The front: bake target, bake pass and shell.
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 */
export function createHaboob(ctx, tier) {
  const { scene, renderer } = ctx;
  let rt = /** @type {THREE.WebGLRenderTarget|null} */ (null);
  let strip = 0;
  /** Strips still to bake in the current full pass, and whether one full pass has finished. */
  let burst = 0;
  let everBaked = false;
  let frame = 0;
  const flowW = new THREE.Vector3(0, 0, 40);
  const lw = new THREE.Vector3(0, 1, 0);
  const bakedLw = new THREE.Vector3(0, 1, 0);
  const bakeMat = new THREE.ShaderMaterial({
    name: 'haboob-bake',
    uniforms: { uVolTex: DK.uVolTex, uLw: { value: lw }, uFlowW: { value: flowW } },
    defines: { STEPS: tier.wallSteps, TAPS: tier.wallLightTaps },
    vertexShader: BAKE_VERT,
    fragmentShader: BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const bakeScene = new THREE.Scene();
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const bakeMesh = new THREE.Mesh(tri, bakeMat);
  bakeMesh.frustumCulled = false;
  bakeScene.add(bakeMesh);
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const wg = new Float32Array(WG_N);
  const wgTarget = new Float32Array(WG_N);
  let wgValid = false;
  const uniforms = {
    uBake: { value: /** @type {THREE.Texture|null} */ (null) },
    uPlayerU: { value: 0 },
    uFrontS: { value: 0 },
    uSpan: { value: 300 },
    uGrow: { value: 1 },
    uWG: { value: wg },
    uAlpha: { value: 0 },
    uAirAway: { value: new THREE.Color() },
    uAirSun: { value: new THREE.Color() },
    uFlowW: { value: flowW },
    uLw: { value: lw },
    uRelief: { value: 1 },
  };
  const fogShare = { value: { x: 0, y: 0, z: 0, w: 1 } };
  // The wall stands far taller than the haze layer and runs on past the streamed terrain: it
  // takes the dust fog of the scene, half of the blue air and none of the view-distance haze.
  const fogAir = { value: new THREE.Vector4() };
  const sharedAir = fogUniforms().swFogAir;
  let mat = /** @type {THREE.ShaderMaterial|null} */ (null);
  let geo = shellGeometry(tier.wallGrid[0], tier.wallGrid[1]);
  const mesh = new THREE.Mesh(geo, undefined);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.name = 'storm-front';
  mesh.visible = false;
  scene.add(mesh);

  function build(t) {
    const grid = t.wallGrid;
    if (grid[0] !== tier.wallGrid[0] || grid[1] !== tier.wallGrid[1]) {
      geo.dispose();
      geo = shellGeometry(grid[0], grid[1]);
      mesh.geometry = geo;
    }
    tier = t;
    rt?.dispose();
    rt = new THREE.WebGLRenderTarget(t.wallBake[0], t.wallBake[1], {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      generateMipmaps: false,
    });
    rt.texture.name = 'haboob-bake';
    uniforms.uBake.value = rt.texture;
    bakeMat.defines.STEPS = t.wallSteps;
    bakeMat.defines.TAPS = t.wallLightTaps;
    bakeMat.needsUpdate = true;
    mat?.dispose();
    mat = makeLookMaterial({ name: 'storm-front', vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG, uniforms, defines: { EROSION: t.wallErosion }, side: THREE.DoubleSide });
    mat.uniforms.swFogParams = fogShare;
    mat.uniforms.swFogAir = fogAir;
    mesh.material = mat;
    strip = 0;
    burst = 0;
    everBaked = false;
  }
  build(tier);

  const prevVp = new THREE.Vector4();
  /** Redraw `n` vertical strips of the bake (save and restore the renderer state). */
  function bakeStrip(n) {
    if (!rt) return;
    const prev = renderer.getRenderTarget();
    const auto = renderer.autoClear;
    renderer.getViewport(prevVp);
    const w = rt.width;
    const h = rt.height;
    for (let k = 0; k < n; k++) {
      const x0 = Math.floor((strip * w) / tier.wallStrips);
      const x1 = Math.floor(((strip + 1) * w) / tier.wallStrips);
      rt.scissor.set(x0, 0, x1 - x0, h);
      rt.scissorTest = true;
      rt.viewport.set(0, 0, w, h);
      renderer.autoClear = false;
      renderer.setRenderTarget(rt);
      renderer.render(bakeScene, bakeCam);
      strip = (strip + 1) % tier.wallStrips;
    }
    rt.scissorTest = false;
    renderer.setRenderTarget(prev);
    renderer.autoClear = auto;
    if (!prev) renderer.setViewport(prevVp);
  }

  let wgTimer = 0;
  return {
    mesh,
    fogShare,
    setTier: build,
    /** True once every strip has been baked at least once. */
    get ready() {
      return everBaked;
    },
    /**
     * @param {number} dt
     * @param {{ visible: boolean, frontDistance: number, alpha: number, grow: number, airAway: THREE.Color,
     *   airSun: THREE.Color, player: {x: number, z: number}, heightAt: (x: number, z: number) => number,
     *   volReady: boolean, keyDir: THREE.Vector3 }} s
     */
    update(dt, s) {
      const show = s.visible && s.volReady && s.alpha > 0.002;
      if (!s.visible || !s.volReady) {
        mesh.visible = false;
        burst = 0;
        everBaked = false;
        wgValid = false;
        return;
      }
      const L = s.keyDir;
      lw.set(L.x * FIELD_P.x + L.z * FIELD_P.z, L.y, -(L.x * FIELD_W.x + L.z * FIELD_W.z));
      // Flow: coarse octave up and back at 3 m/s, fine at 6 m/s. A tier that bakes once keeps
      // the bake's own flow still (its shell has no flowing detail either).
      if (tier.wallEvery > 0) {
        flowW.x = (flowW.x + 3 * dt) % 256;
        flowW.y = (flowW.y + 6 * dt) % 85.3333;
      }
      flowW.z = 40;
      frame++;
      if (!everBaked && burst === 0) burst = tier.wallStrips;
      if (burst > 0) {
        // A full bake spread over a few frames (the first one while the wall fades in).
        const n = Math.min(4, burst);
        bakeStrip(n);
        burst -= n;
        if (burst === 0) {
          everBaked = true;
          bakedLw.copy(lw);
        }
      } else if (tier.wallEvery > 0) {
        if (frame % tier.wallEvery === 0) bakeStrip(1);
      } else if (bakedLw.dot(lw) < 0.995) {
        // Baked once: again only when the light has moved about 6 degrees.
        burst = tier.wallStrips;
      }
      const ps = s.player.x * FIELD_W.x + s.player.z * FIELD_W.z;
      const pr = s.player.x * FIELD_P.x + s.player.z * FIELD_P.z;
      const span = Math.max(s.frontDistance, 300);
      uniforms.uPlayerU.value = pr;
      uniforms.uFrontS.value = ps - s.frontDistance;
      uniforms.uSpan.value = span;
      uniforms.uGrow.value = s.grow;
      wgTimer -= dt;
      if (wgTimer <= 0 || !wgValid) {
        wgTimer = 0.25;
        const fs = ps - s.frontDistance;
        for (let i = 0; i < WG_N; i++) {
          const uL = columnU(-1 + (2 * i) / (WG_N - 1), span);
          // Under the foot (held back about 50 m behind the nose line).
          const sw = fs - FRONT.BOW * uL * uL - 50;
          const u = pr + uL;
          wgTarget[i] = s.heightAt(FIELD_W.x * sw + FIELD_P.x * u, FIELD_W.z * sw + FIELD_P.z * u);
        }
        if (!wgValid) wg.set(wgTarget);
        wgValid = true;
      }
      // The ground line under the foot follows the terrain smoothly as the front advances.
      const kg = 1 - Math.exp(-dt / 0.3);
      for (let i = 0; i < WG_N; i++) wg[i] += (wgTarget[i] - wg[i]) * kg;
      uniforms.uAlpha.value = everBaked ? s.alpha : 0;
      const sa = sharedAir.value;
      fogAir.value.set(sa.x * 0.5, sa.y, 0, sa.w);
      uniforms.uRelief.value = 1;
      uniforms.uAirAway.value.copy(s.airAway);
      uniforms.uAirSun.value.copy(s.airSun);
      mesh.visible = show;
    },
    dispose() {
      scene.remove(mesh);
      geo.dispose();
      mat?.dispose();
      bakeMat.dispose();
      tri.dispose();
      rt?.dispose();
    },
  };
}
