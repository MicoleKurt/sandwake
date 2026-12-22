/**
 * Whole-body skin map: two textures baked once on the GPU that cover the entire Waker, lips to
 * tail, with nothing repeating. They carry everything longer than about 30 cm: furrows that run
 * through the rings, trunk-like folds around the body, muscle, healed scars, where sand lies,
 * wear and the colour zones. Ring grooves are not in here (they come from the ring layout);
 * nothing here knows where a ring starts, so the skin is one piece.
 *
 * Address: u = (s - BODY_MAP.S0) / BODY_MAP.LEN along the body, v = theta / 2 pi + 0.5 around it
 * (theta 0 on the back). Theta wraps at the belly.
 *
 *   tBodyA  R distance to the nearest furrow or fold, 0..DIST_M m   G sand holding 0..1
 *           B wear 0..1                                             A colour zone 0..1 (mean 0.5)
 *   tBodyB  RG slope of the relief around / along (+-SLOPE)         B relief inward, 0..RELIEF_M m
 *           A scar tissue 0..1
 * @module worm/hide/bodyMap
 */
import * as THREE from 'three';
import { HIDE_NOISE_GLSL, createBaker } from './noise.glsl.js';

export const BODY_MAP = Object.freeze({
  /** Arc position of u = 0: ahead of the closed lips, so the lips share the body's skin. */
  S0: -20,
  /** Metres of arc covered. */
  LEN: 448,
  /** Metres around at the trunk (features are laid out at this girth). */
  GIRTH: 2 * Math.PI * 19,
  /** Full scale of tBodyA.r, metres. */
  DIST_M: 1,
  /** Full scale of tBodyB.b, metres inward. */
  RELIEF_M: 1.2,
  /** Full scale of tBodyB.rg. */
  SLOPE: 1.4,
  /**
   * The saddle window: no geometric relief within FLAT m of S over the back (feet, hooks and
   * reins are placed on the plain ring surface).
   */
  SADDLE: { S: 76, FLAT: 14, FADE: 12 },
});

/** Map size per preset: along the body x around it. */
export const BODY_MAP_SIZE = Object.freeze({ low: [1024, 256], medium: [2048, 512], high: [4096, 1024], ultra: [4096, 1024] });

/**
 * Healed scars, placed by hand: [s, theta, length m, angle to the body axis rad, half width m].
 * Slashes from old rock, two scraped patches on the left flank, a few puckered pits (length 0).
 * At most three in any 40 m; none on the back at the saddle.
 */
export const SCARS = Object.freeze([
  [22, 0.7, 7, 0.5, 0.22],
  [31, -1.3, 11, -0.35, 0.3],
  [58, -0.95, 14, 0.62, 0.34],
  [73, 1.75, 0, 0, 1.1],
  [88, 1.05, 9, -0.8, 0.26],
  [103, -1.5, 13, 0.12, 2.6],
  [118, 0.35, 16, 0.42, 0.36],
  [139, -0.5, 0, 0, 1.4],
  [152, 1.5, 12, 0.9, 0.3],
  [171, -1.2, 20, -0.28, 0.42],
  [188, 0.6, 0, 0, 0.9],
  [204, 1.25, 15, -0.55, 0.32],
  [221, -0.8, 10, 1.05, 0.28],
  [238, -1.45, 14, 0.08, 2.9],
  [256, 0.95, 18, 0.33, 0.4],
  [274, -0.25, 9, -0.7, 0.25],
  [291, 1.4, 0, 0, 1.3],
  [309, -1.1, 16, 0.5, 0.34],
  [330, 0.5, 11, -0.4, 0.3],
  [351, -0.7, 0, 0, 1.0],
  [372, 1.1, 10, 0.6, 0.24],
  [395, -0.9, 7, -0.5, 0.2],
]);

/**
 * JS twin of the shader's geometric relief weight: how much of the map's relief is pushed into
 * the mesh at arc s and angle theta (0 across the back at the saddle and at the lip root).
 * @param {number} s @param {number} th
 */
export function reliefWeight(s, th) {
  const W = BODY_MAP.SADDLE;
  const sm = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const near = 1 - sm(W.FLAT, W.FLAT + W.FADE, Math.abs(s - W.S));
  const back = 1 - sm(0.75, 1.5, Math.abs(th));
  return sm(6, 16, s) * (1 - near * back);
}

/** GLSL of `reliefWeight` and of the map address. */
export const BODY_MAP_GLSL = /* glsl */ `
vec2 wkBodyUv( float s, float th ) { return vec2( ( s - ( ${BODY_MAP.S0.toFixed(1)} ) ) / ${BODY_MAP.LEN.toFixed(1)}, th / 6.2831853 + 0.5 ); }
float wkReliefW( float s, float th ) {
	float nr = 1.0 - smoothstep( ${BODY_MAP.SADDLE.FLAT.toFixed(1)}, ${(BODY_MAP.SADDLE.FLAT + BODY_MAP.SADDLE.FADE).toFixed(1)}, abs( s - ${BODY_MAP.SADDLE.S.toFixed(1)} ) );
	return smoothstep( 6.0, 16.0, s ) * ( 1.0 - nr * ( 1.0 - smoothstep( 0.75, 1.5, abs( th ) ) ) );
}
`;

// Pass 0, small: the broad fields everything else reads.
const FRAG_LOW = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform float uOut;
#define P( nx, ls ) vec2( vUv.y * float( nx ), s / ( ls ) )
#define PER( nx ) vec2( float( nx ), 4096.0 )
void main() {
	float s = vUv.x * ${BODY_MAP.LEN.toFixed(1)} + ( ${BODY_MAP.S0.toFixed(1)} );
	if ( uOut < 0.5 ) {
	vec2 w = vec2( hkN( P( 9, 11.0 ), PER( 9 ), 11.0 ) + 0.45 * hkN( P( 23, 4.6 ), PER( 23 ), 12.0 ), hkN( P( 7, 13.0 ), PER( 7 ), 13.0 ) + 0.4 * hkN( P( 31, 3.1 ), PER( 31 ), 14.0 ) );
		gl_FragColor = vec4( w, hkFbm( P( 6, 21.0 ), PER( 6 ), 21.0 ), hkFbm( P( 13, 9.0 ), PER( 13 ), 31.0 ) );
	} else if ( uOut < 1.5 ) {
		gl_FragColor = vec4( hkFbm( P( 17, 7.0 ), PER( 17 ), 33.0 ), hkFbm( P( 9, 8.0 ), PER( 9 ), 35.0 ), hkFbm( P( 14, 5.0 ), PER( 14 ), 37.0 ), hkFbm( P( 8, 15.0 ), PER( 8 ), 61.0 ) );
	} else {
		float zone = clamp( 0.5 + 0.9 * ( 0.6 * hkFbm( vec2( vUv.y * 5.0, s / 26.0 ), vec2( 5.0, 4096.0 ), 91.0 ) + 0.4 * hkFbm( vec2( vUv.y * 21.0, s / 5.5 ), vec2( 21.0, 4096.0 ), 93.0 ) - 0.5 ), 0.0, 1.0 );
		gl_FragColor = vec4( 0.62 * hkFbm( P( 11, 12.0 ), PER( 11 ), 71.0 ) + 0.38 * hkFbm( P( 37, 3.7 ), PER( 37 ), 73.0 ), hkFbm( P( 34, 3.4 ), PER( 34 ), 63.0 ), hkFbm( vec2( vUv.y * 19.0, s / 6.0 ), vec2( 19.0, 4096.0 ), 81.0 ), zone );
	}
}
`;

// Pass 1: R relief (metres inward), G line distance (metres), B scar, A sand holding.
const FRAG_HEIGHT = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform vec2 uSize;
uniform vec4 uScarA[ ${SCARS.length} ];
uniform sampler2D tLow1;
uniform sampler2D tLow2;
uniform sampler2D tLow3;
uniform float uScarW[ ${SCARS.length} ];
const float GIRTH = ${BODY_MAP.GIRTH.toFixed(4)};
// Distance to the zero line of a noise field, metres: |f| over its slope across the map.
float hkLine( float f, vec2 mpp ) {
	vec2 g = vec2( dFdy( f ) / mpp.y, dFdx( f ) / mpp.x );
	return abs( f ) / max( length( g ), 0.02 );
}
void main() {
	float s = vUv.x * ${BODY_MAP.LEN.toFixed(1)} + ( ${BODY_MAP.S0.toFixed(1)} );
	float th = ( vUv.y - 0.5 ) * 6.2831853;
	float x = vUv.y * GIRTH;
	vec2 mpp = vec2( ${BODY_MAP.LEN.toFixed(1)}, GIRTH ) / uSize;
	// Cells are given as (around, along); 'around' cell counts are whole, so theta wraps.
	#define P( nx, ls ) vec2( vUv.y * float( nx ), s / ( ls ) )
	#define PER( nx ) vec2( float( nx ), 4096.0 )
	vec4 lo1 = texture( tLow1, vUv );
	vec4 lo2 = texture( tLow2, vUv );
	vec4 lo3 = texture( tLow3, vUv );
	vec2 w = lo1.xy;
	// Which way the skin folds here: along the body, around it, or hardly at all.
	float zone = lo1.z;
	float belly = smoothstep( 2.0, 2.75, abs( th ) );
	float head = 1.0 - smoothstep( 2.0, 12.0, s );
	float alongK = smoothstep( 0.42, 0.62, zone + 0.35 * head );
	float aroundK = smoothstep( 0.60, 0.42, zone ) * ( 1.0 - head );
	float dens = lo1.w;

	// Long furrows: through ring after ring, forking where two families meet, dying out.
	float f1 = sin( 3.14159265 * ( vUv.y * 38.0 + 1.5 * w.x + 1.6 * hkN( P( 8, 30.0 ), PER( 8 ), 41.0 ) ) );
	float d1 = hkLine( f1, mpp );
	float k1 = smoothstep( 0.42, 0.66, dens + 0.3 * alongK - 0.12 ) * ( 0.3 + 0.7 * alongK );
	float f2 = hkN( P( 58, 11.0 ) + w * vec2( 0.8, 0.22 ), PER( 58 ), 43.0 );
	float d2 = hkLine( f2, mpp );
	float k2 = smoothstep( 0.45, 0.7, lo2.x + 0.2 * alongK - 0.13 ) * ( 0.3 + 0.7 * alongK );
	// Folds around the body, like an elephant's trunk: uneven, running a few metres to a third
	// of the way round, strongest where the long furrows are weak.
	float f3 = hkN( P( 7, 2.3 ) + w.yx * vec2( 0.16, 0.55 ), PER( 7 ), 51.0 );
	float d3 = hkLine( f3, mpp );
	float k3 = smoothstep( 0.36, 0.6, lo2.y + 0.25 * aroundK - 0.14 ) * ( 0.25 + 0.75 * aroundK );
	float f4 = hkN( P( 15, 0.95 ) + w.yx * vec2( 0.3, 0.9 ), PER( 15 ), 53.0 );
	float d4 = hkLine( f4, mpp );
	float k4 = smoothstep( 0.42, 0.64, lo2.z + 0.2 * aroundK - 0.1 ) * ( 0.3 + 0.7 * aroundK );
	k3 *= 1.0 - 0.75 * belly; k4 *= 1.0 - 0.5 * belly; k1 *= 1.0 - 0.6 * belly;

	// Relief, metres inward: a soft V with rolled shoulders for every line.
	#define FOLD( d, hw ) ( 0.62 * ( 1.0 - smoothstep( 0.0, hw, d ) ) + 0.38 * exp( - ( d ) * ( d ) / ( 5.0 * hw * hw ) ) )
	float r1 = k1 * 0.34 * FOLD( d1, 0.3 );
	float r2 = k2 * 0.17 * FOLD( d2, 0.18 );
	float r3 = k3 * 0.3 * FOLD( d3, 0.32 );
	float r4 = k4 * 0.15 * FOLD( d4, 0.16 );
	float H = max( r1, r3 ) + 0.55 * min( r1, r3 ) + max( r2, r4 ) + 0.4 * min( r2, r4 );
	// The head is smaller: so are its folds.
	H *= 0.55 + 0.45 * smoothstep( 10.0, 50.0, s );
	// Muscle under the skin: broad, different on the two flanks.
	float m = lo2.w;
	H += 0.42 * smoothstep( 0.72, 0.28, m );
	H += 0.10 * ( 1.0 - lo3.y );
	// The ragged fold down the belly (it hides nothing in the map, theta wraps cleanly).
	float bx = ( 3.14159265 - abs( th ) ) * 19.0 + 1.4 * w.x * sign( th );
	H += 0.35 * FOLD( abs( bx ), 0.5 ) * smoothstep( 14.0, 30.0, s );

	// Scars: a smooth pale middle with a puckered rim; they erase the folds they cross.
	float scar = 0.0;
	float rim = 0.0;
	for ( int i = 0; i < ${SCARS.length}; i ++ ) {
		vec4 a = uScarA[ i ];
		float dx = x - ( a.y / 6.2831853 + 0.5 ) * GIRTH;
		dx -= GIRTH * floor( dx / GIRTH + 0.5 );
		vec2 q = vec2( dx, s - a.x );
		q += 0.35 * vec2( w.x, w.y );
		vec2 dir = vec2( sin( a.w ), cos( a.w ) );
		float t = clamp( dot( q, dir ), -0.5 * a.z, 0.5 * a.z );
		float taper = a.z > 0.1 ? 1.0 - 0.75 * pow( abs( t ) / ( 0.5 * a.z ), 2.0 ) : 1.0;
		float hw = uScarW[ i ] * taper * ( 0.8 + 0.4 * dens );
		float d = length( q - dir * t );
		float c = 1.0 - smoothstep( 0.55 * hw, hw, d );
		scar = max( scar, c );
		rim = max( rim, ( 1.0 - smoothstep( 0.0, 0.5 * hw + 0.12, abs( d - 1.15 * hw ) ) ) );
	}
	H = mix( H, 0.12, scar * 0.85 );
	H = max( 0.0, H + 0.1 * scar - 0.09 * rim * ( 1.0 - scar ) );

	float line = min( min( d1 / max( k1, 0.03 ), d3 / max( k3, 0.03 ) ), 1.4 * min( d2 / max( k2, 0.03 ), d4 / max( k4, 0.03 ) ) );
	// Sand lies in the folds, in the hollows between muscles and in broad drifts.
	float sand = lo3.x;
	sand = clamp( smoothstep( 0.3, 0.72, sand ) + 0.35 * ( H - 0.25 ), 0.0, 1.0 ) * ( 1.0 - scar );
	gl_FragColor = vec4( H, line, scar, sand );
}
`;

// Pass 2: tBodyA (uOut 0) and tBodyB (uOut 1).
const FRAG_DERIVE = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform sampler2D tH;
uniform sampler2D tLow3;
uniform vec2 uSize;
uniform float uOut;
void main() {
	vec4 lo3 = texture( tLow3, vUv );
	vec4 h = texture( tH, vUv );
	vec2 e = 1.0 / uSize;
	vec2 mpp = vec2( ${BODY_MAP.LEN.toFixed(1)}, ${BODY_MAP.GIRTH.toFixed(4)} ) / uSize;
	// Slope of the surface height (minus the inward relief), around then along.
	float hx = texture( tH, vUv + vec2( 0.0, e.y ) ).r - texture( tH, vUv - vec2( 0.0, e.y ) ).r;
	float hs = texture( tH, vUv + vec2( e.x, 0.0 ) ).r - texture( tH, vUv - vec2( e.x, 0.0 ) ).r;
	vec2 slope = - vec2( hx / ( 2.0 * mpp.y ), hs / ( 2.0 * mpp.x ) );
	if ( uOut < 0.5 ) {
		float wear = clamp( 1.15 - 2.3 * h.r + 0.5 * ( lo3.z - 0.5 ), 0.0, 1.0 );
		float zone = lo3.w;
		gl_FragColor = vec4( clamp( h.g / ${BODY_MAP.DIST_M.toFixed(1)}, 0.0, 1.0 ), h.a, wear, zone );
	} else {
		gl_FragColor = vec4( clamp( slope / ${(2 * BODY_MAP.SLOPE).toFixed(2)} + 0.5, 0.0, 1.0 ), clamp( h.r / ${BODY_MAP.RELIEF_M.toFixed(2)}, 0.0, 1.0 ), h.b );
	}
}
`;

/**
 * Bake the body map for a preset.
 * @param {THREE.WebGLRenderer} renderer
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @returns {{ tBodyA: THREE.Texture, tBodyB: THREE.Texture, dispose: () => void }}
 */
export function bakeBodyMap(renderer, preset) {
  const [w, h] = BODY_MAP_SIZE[preset] || BODY_MAP_SIZE.medium;
  const mk = (type, mips, k = 1) =>
    new THREE.WebGLRenderTarget(w / k, h / k, {
      type,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: mips,
      minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.RepeatWrapping,
      colorSpace: THREE.NoColorSpace,
      anisotropy: mips ? 8 : 1,
    });
  const rtH = mk(THREE.HalfFloatType, false);
  const rtA = mk(THREE.UnsignedByteType, true);
  const rtB = mk(THREE.UnsignedByteType, true);
  const size = { value: new THREE.Vector2(w, h) };
  const baker = createBaker(renderer, THREE);
  // The narrowest broad field is about 2 m across: 0.45 m texels hold it.
  const k = Math.max(1, w / 1024);
  const low = [0, 1, 2].map((i) => {
    const rt = mk(THREE.HalfFloatType, false, k);
    baker.run(FRAG_LOW, rt, { uOut: { value: i } });
    return rt;
  });
  const tLow = { tLow1: { value: low[0].texture }, tLow2: { value: low[1].texture }, tLow3: { value: low[2].texture } };
  baker.run(FRAG_HEIGHT, rtH, {
    uSize: size,
    ...tLow,
    uScarA: { value: SCARS.map((s) => new THREE.Vector4(s[0], s[1], s[2], s[3])) },
    uScarW: { value: SCARS.map((s) => s[4]) },
  });
  baker.run(FRAG_DERIVE, rtA, { tH: { value: rtH.texture }, tLow3: tLow.tLow3, uSize: size, uOut: { value: 0 } });
  baker.run(FRAG_DERIVE, rtB, { tH: { value: rtH.texture }, tLow3: tLow.tLow3, uSize: size, uOut: { value: 1 } });
  baker.end();
  for (const rt of [...low, rtH]) rt.dispose();
  return {
    tBodyA: rtA.texture,
    tBodyB: rtB.texture,
    dispose() {
      rtA.dispose();
      rtB.dispose();
    },
  };
}
