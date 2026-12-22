/**
 * Cliff wall relief (docs/notes/v2-rocks.md R1): one tile, 25.6 x 12.8 m, baked once on the
 * GPU. Courses of jointed sandstone blocks, each block standing proud by its own amount and
 * tilted on its own, so light breaks up into planes; open joints and partings, broken corners,
 * spalls, conchoidal chips, thin sub-beds, and hollows in the soft courses only.
 *
 * Channels: RG slope / 4 + 0.5, B height ((h + 0.3) / 1.1), A cavity (joints, under ledges).
 * The tile repeats along the wall; its top and bottom edges are straight partings, so the
 * shader shifts and mirrors every 12.8 m row by itself (`rkWall` in rockMaterial.js).
 * @module world/rockLook/wallBake
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';
import { bakeStrips } from './debrisBake.js';

/** Tile width along the wall, metres. */
export const WALL_W = 25.6;
/** Tile height, metres. */
export const WALL_H = 12.8;
/** Slope decode gain. */
export const WALL_SLOPE = 4.0;
/** Courses per tile. */
export const WALL_COURSES = 11;

/**
 * The courses of the tile (pure): bottoms, and per course its joint count, how far its
 * blocks stand out, its softness (0 hard .. 1 soft) and the seed of its joints. A few
 * courses share the joints of the one below, so a joint now and then runs through two beds.
 * @param {number} [seed]
 * @returns {{y: Float32Array, k: THREE.Vector4[]}}
 */
export function wallCourses(seed = 0x3a11) {
  const rand = mulberry32(seed);
  const t = [];
  let sum = 0;
  for (let i = 0; i < WALL_COURSES; i++) {
    t[i] = Math.exp(Math.log(0.35) + (Math.log(2.6) - Math.log(0.35)) * rand());
    sum += t[i];
  }
  const y = new Float32Array(WALL_COURSES + 1);
  for (let i = 0; i < WALL_COURSES; i++) y[i + 1] = y[i] + (t[i] / sum) * WALL_H;
  y[WALL_COURSES] = WALL_H;
  const k = [];
  for (let i = 0; i < WALL_COURSES; i++) {
    const th = y[i + 1] - y[i];
    const soft = rand() < 0.27 ? 0.7 + 0.3 * rand() : 0.35 * rand();
    const prev = k[i - 1];
    const share = prev && rand() < 0.22;
    const n = share ? prev.x : Math.round(WALL_W / Math.min(5, Math.max(1.1, th * (1.1 + 2.2 * rand()))));
    k.push(new THREE.Vector4(n, soft > 0.6 ? 0.1 : 0.16 + 0.3 * rand(), soft, share ? prev.w : Math.floor(rand() * 900)));
  }
  return { y, k };
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uY[ ${WALL_COURSES + 1} ];
uniform int uTaps;
uniform vec4 uK[ ${WALL_COURSES} ];
#define W ${WALL_W.toFixed(1)}
#define H ${WALL_H.toFixed(1)}

float h21( vec2 q ) {
	vec3 p3 = fract( vec3( q.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
// Value noise on a lattice of 'per' cells (periodic on both axes).
float vn( vec2 p, vec2 per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = h21( mod( i, per ) );
	float b = h21( mod( i + vec2( 1.0, 0.0 ), per ) );
	float c = h21( mod( i + vec2( 0.0, 1.0 ), per ) );
	float d = h21( mod( i + vec2( 1.0, 1.0 ), per ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
float fb( vec2 uv, vec2 per ) {
	return 0.55 * vn( uv * per, per ) + 0.29 * vn( uv * per * 2.0 + 3.0, per * 2.0 ) + 0.16 * vn( uv * per * 4.0 + 7.0, per * 4.0 );
}
// Chips: every cell is a plane tilted its own way (sharp arrises where two meet).
float chips( vec2 uv, vec2 per, out float f1 ) {
	vec2 p = uv * per;
	vec2 i = floor( p ), f = fract( p );
	float best = 8.0;
	vec2 br = vec2( 0.0 ), bc = vec2( 0.0 );
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			vec2 r = f - g - vec2( h21( c + 1.3 ), h21( c + 19.19 ) );
			float d = dot( r, r );
			if ( d < best ) { best = d; br = r; bc = c; }
		}
	}
	f1 = sqrt( best );
	return dot( br, vec2( h21( bc + 5.7 ), h21( bc + 11.9 ) ) - 0.5 ) * 2.0 + 0.35 * ( h21( bc + 23.1 ) - 0.5 );
}
float bnd( int i, float x ) {
	if ( i <= 0 ) return 0.0;
	if ( i >= ${WALL_COURSES} ) return H;
	float y = uY[ i ];
	float a = 0.42 * min( y - uY[ i - 1 ], uY[ i + 1 ] - y );
	float s = float( i ) * 7.0;
	return y + a * ( 1.4 * vn( vec2( x * 5.0, s ), vec2( 5.0, 128.0 ) ) + 0.5 * vn( vec2( x * 23.0, s + 1.0 ), vec2( 23.0, 128.0 ) ) - 0.95 ) + 0.03 * ( vn( vec2( x * 140.0, s + 2.0 ), vec2( 140.0, 128.0 ) ) - 0.5 );
}
float jpos( float k, vec4 c ) { return k + 0.72 * ( h21( vec2( mod( k, c.x ), c.w ) ) - 0.5 ); }
// Block of course c at (x m, y m): left and right joint and position in joint units, block id.
vec4 blk( vec4 c, float x, float y ) {
	float lean = 0.16 * ( h21( vec2( c.w, 3.0 ) ) - 0.5 );
	float q = ( x + lean * y ) / W * c.x;
	float k = floor( q );
	k += step( jpos( k, c ), q ) + step( jpos( k + 1.0, c ), q ) - 1.0;
	return vec4( jpos( k, c ), jpos( k + 1.0, c ), q, k );
}
float wallAt( vec2 uv, out float cav ) {
	uv.x = fract( uv.x );
	float x = uv.x * W;
	float y = clamp( uv.y, 0.0, 0.99999 ) * H;
	int ci = 0;
	float lo = 0.0, hi = H;
	for ( int i = 1; i <= ${WALL_COURSES}; i++ ) {
		float b = bnd( i, uv.x );
		if ( y < b ) { hi = b; ci = i - 1; break; }
		lo = b;
	}
	vec4 c = uK[ ci ];
	float fi = float( ci );
	float soft = c.z;
	// No joint is a ruled line: it wanders by a hand to a forearm and steps where chips left it.
	float wob = 0.55 * ( fb( uv + 0.21, vec2( 13.0, 9.0 ) ) - 0.5 ) + 0.16 * ( vn( uv * vec2( 90.0, 45.0 ), vec2( 90.0, 45.0 ) ) - 0.5 );
	vec4 b = blk( c, x + wob, y );
	float sp = W / c.x;
	float id = mod( b.w, c.x );
	vec2 bh = vec2( id + 0.5, fi * 13.0 + 2.0 );
	float dl = ( b.z - b.x ) * sp, dr = ( b.y - b.z ) * sp;
	float dj = min( dl, dr );
	float db = min( y - lo, hi - y );
	vec2 lc = vec2( dl - dr, ( y - lo ) - ( hi - y ) ) * 0.5;
	float h = c.y * h21( bh ) + dot( lc, ( vec2( h21( bh + 3.0 ), h21( bh + 6.0 ) ) - 0.5 ) * vec2( 0.3, 0.24 ) );
	// Weathered arrises: tight on hard beds, rolled over on soft ones.
	float r = mix( 0.06 + 0.22 * h21( bh + 9.0 ), 0.45, soft );
	float e = min( dj, db );
	float q = 1.0 - clamp( e / r, 0.0, 1.0 );
	h -= r * 0.55 * q * q;
	// A corner broken off.
	float cr = ( h21( bh + 12.0 ) < 0.45 ? 0.15 + 0.45 * h21( bh + 14.0 ) : 0.0 ) * ( 0.7 + 0.6 * vn( uv * vec2( 60.0, 30.0 ), vec2( 60.0, 30.0 ) ) );
	h -= 0.7 * max( 0.0, cr - ( dl + abs( lc.y + ( h21( bh + 15.0 ) < 0.5 ? 1.0 : -1.0 ) * 0.5 * ( hi - lo ) ) ) );
	// Spall: a shallow flake with one sharp arc above.
	float spa = 0.0;
	if ( h21( bh + 21.0 ) < 0.3 ) {
		vec2 sc = lc - ( vec2( h21( bh + 22.0 ), h21( bh + 23.0 ) ) - 0.5 ) * vec2( b.y - b.x, 1.0 ) * vec2( sp, hi - lo ) * 0.6;
		sc.y *= 1.3;
		float sr = 0.3 + 0.8 * h21( bh + 24.0 );
		float sd = length( sc ) / sr + 0.35 * ( fb( uv, vec2( 50.0, 25.0 ) ) - 0.5 );
		spa = ( 1.0 - smoothstep( 0.9, 1.0, sd ) ) * smoothstep( -0.9, 0.7, sc.y / sr );
		h -= 0.14 * spa;
	}
	// Broken faces: chips of about 0.8 m and 0.25 m, a little warped.
	vec2 wv = ( vec2( fb( uv + 0.31, vec2( 24.0, 12.0 ) ), fb( uv + 0.77, vec2( 24.0, 12.0 ) ) ) - 0.5 ) * 0.03;
	float f1, f2;
	float hard = 1.0 - soft;
	h += 0.17 * hard * chips( uv + wv, vec2( 26.0, 19.0 ), f1 ) * vn( uv * vec2( 9.0, 5.0 ) + 3.0, vec2( 9.0, 5.0 ) );
	h += 0.055 * hard * chips( uv + wv * 0.7, vec2( 90.0, 66.0 ), f2 ) * smoothstep( 0.35, 0.65, vn( uv * vec2( 13.0, 7.0 ), vec2( 13.0, 7.0 ) ) );
	// Thin beds inside the course, cross-bedded in some.
	float dip = h21( vec2( fi, 41.0 ) ) < 0.3 ? 2.0 * floor( 3.0 * h21( vec2( fi, 43.0 ) ) - 1.0 ) * W / 40.0 : 0.0;
	float bed = y * 5.5 + dip * uv.x * 8.0 + 1.6 * fb( uv, vec2( 8.0, 6.0 ) );
	float bf = fract( bed );
	float line = smoothstep( 0.0, 0.12, bf ) * smoothstep( 1.0, 0.8, bf );
	float bedM = smoothstep( 0.4, 0.62, fb( uv + 0.13, vec2( 11.0, 9.0 ) ) );
	h -= ( 0.028 + 0.03 * soft ) * ( 1.0 - line ) * bedM;
	h += 0.03 * soft * ( h21( vec2( floor( bed ), fi ) ) - 0.5 );
	// Hollows in the soft courses.
	float hc = 0.0;
	if ( soft > 0.6 ) {
		float f3;
		chips( uv + wv * 0.5, vec2( 110.0, 84.0 ), f3 );
		hc = smoothstep( 0.62, 0.2, f3 ) * smoothstep( 0.5, 0.68, fb( uv + 0.5, vec2( 10.0, 8.0 ) ) );
		h -= 0.09 * hc;
	}
	h += 0.035 * ( fb( uv, vec2( 70.0, 36.0 ) ) - 0.5 );
	// Open joints and partings.
	float jh = h21( vec2( dl < dr ? id : mod( id + 1.0, c.x ), c.w + 5.0 ) );
	float jw = 0.012 + 0.05 * jh * vn( vec2( uv.y * 24.0, id ), vec2( 24.0, 64.0 ) );
	// (open in stretches, closed to a hairline or healed between them)
	float jo = ( jh < 0.35 ? 0.15 : 1.0 ) * smoothstep( 0.35, 0.6, fb( uv + 0.63, vec2( 15.0, 13.0 ) ) );
	float gj = ( 1.0 - smoothstep( jw, jw + 0.03, dj ) ) * jo;
	float pw = 0.045 * vn( vec2( uv.x * 40.0, fi ), vec2( 40.0, 32.0 ) );
	float gp = ( 1.0 - smoothstep( pw, pw + 0.03, db ) ) * smoothstep( 0.25, 0.5, vn( vec2( uv.x * 17.0, fi + 9.0 ), vec2( 17.0, 32.0 ) ) );
	float g = max( gj, gp );
	h -= 0.16 * g;
	// Shade under a block that stands further out than this one.
	int cu = ci + 1 < ${WALL_COURSES} ? ci + 1 : 0;
	vec4 k2 = uK[ cu ];
	vec4 b2 = blk( k2, x, hi );
	float h2 = k2.y * h21( vec2( mod( b2.w, k2.x ) + 0.5, float( cu ) * 13.0 + 2.0 ) );
	float un = clamp( ( h2 - h ) * 3.0, 0.0, 1.0 ) * ( 1.0 - smoothstep( 0.0, 0.5, hi - y ) );
	cav = clamp( max( g, 0.75 * un ) + 0.3 * q * q + 0.5 * hc + 0.25 * ( 1.0 - line ) * bedM, 0.0, 1.0 );
	return h;
}
void main() {
	// One call site in a loop to a uniform: the Direct3D compiler inlines five copies for a
	// minute otherwise (core/preload-bakes.js singleCallSite).
	vec2 e = 1.0 / uRes;
	float cav = 0.0, h = 0.0, hx = 0.0, hy = 0.0;
	for ( int k = 0; k < uTaps; k++ ) {
		vec2 o = k == 0 ? vec2( 0.0 ) : k == 1 ? vec2( e.x, 0.0 ) : k == 2 ? vec2( -e.x, 0.0 ) : k == 3 ? vec2( 0.0, e.y ) : vec2( 0.0, -e.y );
		float d = 0.0;
		float s = wallAt( vUv + o, d );
		if ( k == 0 ) { h = s; cav = d; }
		else if ( k == 1 ) hx = s;
		else if ( k == 2 ) hx -= s;
		else if ( k == 3 ) hy = s;
		else hy -= s;
	}
	vec2 s = vec2( hx / ( 2.0 * e.x * W ), hy / ( 2.0 * e.y * H ) );
	gl_FragColor = vec4( clamp( s / ${WALL_SLOPE.toFixed(1)} + 0.5, 0.0, 1.0 ), clamp( ( h + 0.3 ) / 1.1, 0.0, 1.0 ), cav );
}
`;

/**
 * Bake the wall relief tile (GPU, once), in strips so no single draw holds an integrated GPU.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} [width] texels along the wall (height is half of it)
 * @returns {THREE.WebGLRenderTarget}
 */
export function bakeWall(renderer, width = 2048) {
  const height = width / 2;
  const { y, k } = wallCourses();
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uRes: { value: new THREE.Vector2(width, height) }, uTaps: { value: 5 }, uY: { value: y }, uK: { value: k } },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  return bakeStrips(renderer, mat, width, height, 8);
}
