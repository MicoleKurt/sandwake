/**
 * Close-range hide textures, baked on the GPU in metres: a tileable 8 m square of thick, dry,
 * cracked skin and a tileable 1.3 m square of pores and grit. Cracks are lines that fork and
 * die out, longer along the body than around it, never closed cells: the hide must read as one
 * bark-like skin, not as scales or plates.
 *
 *   tHideA  R height 0..1 (HIDE_RELIEF_M deep)  G openness (cavity)  B wear (high spots)  A crack
 *   tHideB  RG slope around / along (+-HIDE_SLOPE)  B wide crack (sand can lie in it)  A soft noise
 *   tDetail RG slope (+-GRIT_SLOPE)  B pore / pit darkness  A caught grains and small stones
 *
 * Slopes, not normals, are stored so mip levels average correctly.
 * @module worm/hide/skinTile
 */
import * as THREE from 'three';
import { HIDE_NOISE_GLSL, createBaker } from './noise.glsl.js';

/** World size of one hide tile, metres (u around the body, v along it). */
export const HIDE_TILE_M = 8;
/** Depth range of the tile's height channel, metres. */
export const HIDE_RELIEF_M = 0.22;
/** Full scale of tHideB.rg. */
export const HIDE_SLOPE = 2.2;
/** World size of one grit tile, metres, and the full scale of its slopes. */
export const GRIT_TILE_M = 1.3;
export const GRIT_SLOPE = 1.2;
/** Hide bake size per quality preset. */
export const BAKE_SIZE = { low: 512, medium: 1024, high: 2048, ultra: 2048 };
/** Grit bake size per quality preset. */
export const GRIT_SIZE = { low: 512, medium: 512, high: 1024, ultra: 1024 };

// Pass 0, small: the broad fields (how the cracks wander, where each family of them runs).
// uOut 0: warp xy, long-crack mask, cross-crease mask. uOut 1: finer masks and crack width.
const FRAG_LOW = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform float uOut;
#define P( a, b ) ( vUv * vec2( float( a ), float( b ) ) )
#define Q( a, b ) vec2( float( a ), float( b ) )
void main() {
	if ( uOut < 0.5 ) {
	vec2 w = 0.7 * vec2( hkN( P( 5, 4 ), Q( 5, 4 ), 101.0 ) + 0.5 * hkN( P( 13, 9 ), Q( 13, 9 ), 102.0 ), hkN( P( 4, 5 ), Q( 4, 5 ), 103.0 ) + 0.5 * hkN( P( 11, 12 ), Q( 11, 12 ), 104.0 ) );
		float zone = hkFbm( P( 3, 2 ), Q( 3, 2 ), 111.0 );
		float dry = hkFbm( P( 7, 5 ), Q( 7, 5 ), 113.0 );
		gl_FragColor = vec4( w, zone * 0.35 + dry * 0.35 + 0.3 * hkFbm( P( 9, 5 ), Q( 9, 5 ), 117.0 ), zone * 0.45 + dry * 0.2 + 0.35 * hkFbm( P( 5, 9 ), Q( 5, 9 ), 119.0 ) );
	} else {
		gl_FragColor = vec4( hkFbm( P( 9, 6 ), Q( 9, 6 ), 131.0 ), hkFbm( P( 7, 8 ), Q( 7, 8 ), 133.0 ), hkFbm( P( 11, 9 ), Q( 11, 9 ), 139.0 ), hkFbm( P( 17, 13 ), Q( 17, 13 ), 115.0 ) );
	}
}
`;

// Pass 1: R height (metres, about -0.22..0.0), G crack core, B wide crack, A unused.
const FRAG_HEIGHT = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform float uSizePx;
uniform sampler2D tLow1;
uniform sampler2D tLow2;
const float TILE = ${HIDE_TILE_M.toFixed(1)};
float hkLine( float f, float mpp ) {
	return abs( f ) / max( length( vec2( dFdx( f ), dFdy( f ) ) ) / mpp, 0.05 );
}
#define P( a, b ) ( vUv * vec2( float( a ), float( b ) ) )
#define Q( a, b ) vec2( float( a ), float( b ) )
// A crack: sharp V core with rolled, slightly raised lips.
float crack( float d, float hw ) { return 0.7 * ( 1.0 - smoothstep( 0.0, hw, d ) ) + 0.3 * exp( - d * d / ( 6.0 * hw * hw ) ); }
void main() {
	float mpp = TILE / uSizePx;
	vec4 lo1 = texture( tLow1, vUv );
	vec4 lo2 = texture( tLow2, vUv );
	vec2 w = lo1.xy;
	vec2 w2 = vec2( hkN( P( 37, 29 ), Q( 37, 29 ), 105.0 ), hkN( P( 31, 41 ), Q( 31, 41 ), 106.0 ) );
	float vary = 0.6 + 0.8 * lo2.w;

	// Deep cracks along the body, 0.6 to 1.5 m apart, 8 to 20 cm deep.
	float d1 = hkLine( sin( 3.14159265 * ( vUv.x * 10.0 + 1.5 * hkN( P( 3, 2 ), Q( 3, 2 ), 120.0 ) + 0.5 * hkN( P( 7, 5 ), Q( 7, 5 ), 121.0 ) + 0.09 * hkN( P( 19, 31 ), Q( 19, 31 ), 122.0 ) ) ), mpp );
	float k1 = smoothstep( 0.36, 0.58, lo1.z );
	// Shallower creases around the body where the long cracks thin out.
	float d2 = hkLine( sin( 3.14159265 * ( vUv.y * 8.0 + 1.4 * hkN( P( 2, 3 ), Q( 2, 3 ), 123.0 ) + 0.5 * hkN( P( 5, 7 ), Q( 5, 7 ), 124.0 ) + 0.09 * hkN( P( 31, 19 ), Q( 31, 19 ), 126.0 ) ) ), mpp );
	float k2 = smoothstep( 0.6, 0.4, lo1.w );
	// Second and third cracks between them: shorter, forking off the deep ones.
	float d3 = hkLine( hkN( P( 27, 6 ) + w * vec2( 1.1, 0.3 ), Q( 27, 6 ), 125.0 ), mpp );
	float k3 = smoothstep( 0.38, 0.62, lo2.x );
	float d4 = hkLine( hkN( P( 7, 25 ) + w.yx * vec2( 0.35, 1.1 ), Q( 7, 25 ), 127.0 ), mpp );
	float k4 = smoothstep( 0.42, 0.64, lo2.y );
	// Wrinkles: fine folds in both directions, pulled about by the bigger ones.
	float d5 = hkLine( hkN( P( 67, 19 ) + w * vec2( 2.6, 0.8 ) + 0.4 * w2, Q( 67, 19 ), 135.0 ), mpp );
	float d6 = hkLine( hkN( P( 23, 61 ) + w.yx * vec2( 1.0, 2.6 ) + 0.4 * w2, Q( 23, 61 ), 137.0 ), mpp );
	float k5 = smoothstep( 0.3, 0.6, lo2.z );
	float d7 = hkLine( hkN( P( 143, 71 ) + 1.6 * w2, Q( 143, 71 ), 141.0 ), mpp );
	float d8 = hkLine( hkN( P( 83, 131 ) + 1.6 * w2.yx, Q( 83, 131 ), 143.0 ), mpp );

	float hw1 = 0.045 * vary;
	float hw2 = 0.04 * vary;
	float hw3 = 0.024 * vary;
	float c1 = k1 * crack( d1, hw1 );
	float c2 = k2 * crack( d2, hw2 );
	float c3 = k3 * crack( d3, hw3 );
	float c4 = k4 * crack( d4, hw3 );
	float c5 = k5 * crack( d5, 0.014 );
	float c6 = ( 1.0 - 0.6 * k5 ) * crack( d6, 0.014 );
	float c78 = max( crack( d7, 0.007 ), 0.8 * crack( d8, 0.007 ) );
	float H = 0.0;
	// The skin swells between the deep cracks.
	H -= 0.045 * k1 * exp( - d1 / 0.16 ) + 0.03 * k2 * exp( - d2 / 0.14 );
	H -= max( 0.13 * c1, 0.075 * c2 );
	H -= max( 0.042 * c3, 0.034 * c4 );
	H -= 0.014 * max( c5, c6 );
	H -= 0.0045 * c78;
	H -= 0.022 * ( 1.0 - ( 0.5 + 0.5 * hkN( P( 10, 6 ), Q( 10, 6 ), 151.0 ) ) ) + 0.012 * ( 1.0 - ( 0.5 + 0.5 * hkN( P( 41, 23 ), Q( 41, 23 ), 153.0 ) ) );
	H += 0.004 * hkN( P( 190, 150 ), Q( 190, 150 ), 155.0 );
	float core = max( max( k1 * ( 1.0 - smoothstep( 0.3 * hw1, 0.95 * hw1, d1 ) ), 0.85 * k2 * ( 1.0 - smoothstep( 0.3 * hw2, 0.95 * hw2, d2 ) ) ),
		0.7 * max( k3 * ( 1.0 - smoothstep( 0.3 * hw3, hw3, d3 ) ), k4 * ( 1.0 - smoothstep( 0.3 * hw3, hw3, d4 ) ) ) );
	core = max( core, 0.3 * max( c5, c6 ) );
	float wide = max( k1 * ( 1.0 - smoothstep( 0.0, 1.5 * hw1, d1 ) ), k2 * ( 1.0 - smoothstep( 0.0, 1.5 * hw2, d2 ) ) );
	gl_FragColor = vec4( H, core, wide, 1.0 );
}
`;

const FRAG_DERIVE = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform sampler2D tH;
uniform float uSizePx;
uniform float uOut;
void main() {
	vec4 h = texture( tH, vUv );
	float e = 1.0 / uSizePx;
	float m = ${HIDE_TILE_M.toFixed(1)} * e;
	float hx = texture( tH, vUv + vec2( e, 0.0 ) ).r - texture( tH, vUv - vec2( e, 0.0 ) ).r;
	float hy = texture( tH, vUv + vec2( 0.0, e ) ).r - texture( tH, vUv - vec2( 0.0, e ) ).r;
	vec2 slope = vec2( hx, hy ) / ( 2.0 * m );
	// Height against its neighbourhood at 6 and 25 cm: cavities and rubbed high spots.
	float lod = log2( uSizePx / ${HIDE_TILE_M.toFixed(1)} );
	float b1 = textureLod( tH, vUv, max( 0.0, lod - 4.0 ) ).r;
	float b2 = textureLod( tH, vUv, max( 0.0, lod - 2.0 ) ).r;
	float rel = 0.6 * ( h.r - b1 ) + 0.4 * ( h.r - b2 );
	if ( uOut < 0.5 ) {
		float open = clamp( 0.92 + 14.0 * min( rel, 0.0 ) + 4.0 * max( rel, 0.0 ), 0.12, 1.0 );
		float wear = clamp( 26.0 * rel + 0.1, 0.0, 1.0 ) * ( 1.0 - h.g );
		gl_FragColor = vec4( clamp( 1.0 + h.r / ${HIDE_RELIEF_M.toFixed(3)}, 0.0, 1.0 ), open, wear, clamp( h.g, 0.0, 1.0 ) );
	} else {
		gl_FragColor = vec4( clamp( slope / ${(2 * HIDE_SLOPE).toFixed(2)} + 0.5, 0.0, 1.0 ), clamp( h.b, 0.0, 1.0 ), hkFbm( vUv * vec2( 4.0, 4.0 ), vec2( 4.0 ), 171.0 ) );
	}
}
`;

// Pores in loose clusters, hair cracks, and in alpha the grains and small stones caught in sand.
const FRAG_GRIT = /* glsl */ `
${HIDE_NOISE_GLSL}
uniform float uSizePx;
// Nearest feature point: distance (cells), and the cell's random number.
vec2 pts( vec2 p, float n, float seed ) {
	vec2 i = floor( p ); vec2 f = p - i;
	vec2 best = vec2( 9.0, 0.0 );
	for ( int k = 0; k < 9; k ++ ) {
		vec2 g = vec2( float( k % 3 ), float( k / 3 ) ) - 1.0;
		vec4 c = hkCell( i + g, vec2( n ), seed );
		float d = length( g + c.zw - f );
		if ( d < best.x ) best = vec2( d, 0.5 + 0.5 * c.x );
	}
	return best;
}
vec3 grit( vec2 uv ) {
	float clus = hkFbm( uv * 5.0, vec2( 5.0 ), 201.0 );
	vec2 a = pts( uv * 46.0, 46.0, 211.0 );
	float pr = 0.12 + 0.22 * a.y;
	float pore = ( 1.0 - smoothstep( 0.45 * pr, pr, a.x ) ) * smoothstep( 0.42, 0.62, clus ) * step( 0.35, a.y );
	float hair = abs( sin( 3.14159265 * ( uv.x * 14.0 + 2.2 * hkN( uv * vec2( 5.0, 9.0 ), vec2( 5.0, 9.0 ), 221.0 ) ) ) );
	hair = ( 1.0 - smoothstep( 0.0, 0.12, hair ) ) * smoothstep( 0.5, 0.66, hkFbm( uv * 4.0, vec2( 4.0 ), 225.0 ) );
	vec2 g = pts( uv * 88.0, 88.0, 231.0 );
	float gr = 0.18 + 0.3 * g.y * g.y;
	float grain = sqrt( max( 0.0, 1.0 - pow( g.x / gr, 2.0 ) ) ) * step( 0.45, g.y );
	vec2 st = pts( uv * 13.0, 13.0, 241.0 );
	float sr = 0.12 + 0.26 * st.y * st.y;
	float stone = sqrt( max( 0.0, 1.0 - pow( st.x / sr, 2.0 ) ) ) * step( 0.72, st.y );
	float base = 0.5 * hkN( uv * 64.0, vec2( 64.0 ), 251.0 ) + 0.3 * hkN( uv * 128.0, vec2( 128.0 ), 253.0 );
	float H = 0.0011 * base - 0.0042 * pore - 0.0025 * hair + 0.0016 * grain;
	return vec3( H, max( pore, 0.7 * hair ), max( 0.45 * grain, stone ) );
}
void main() {
	float e = 1.0 / uSizePx;
	vec3 c = grit( vUv );
	vec2 s = vec2( grit( vUv + vec2( e, 0.0 ) ).x - c.x, grit( vUv + vec2( 0.0, e ) ).x - c.x ) / ( ${GRIT_TILE_M.toFixed(2)} * e );
	gl_FragColor = vec4( clamp( s / ${(2 * GRIT_SLOPE).toFixed(2)} + 0.5, 0.0, 1.0 ), c.y, c.z );
}
`;

/**
 * Bake the hide tile and the grit tile. Run once at startup and on a preset change.
 * @param {THREE.WebGLRenderer} renderer
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @returns {{ tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture, dispose: () => void }}
 */
export function bakeHideTextures(renderer, preset) {
  const size = BAKE_SIZE[preset] || BAKE_SIZE.medium;
  const grit = GRIT_SIZE[preset] || GRIT_SIZE.medium;
  const mk = (s, type) =>
    new THREE.WebGLRenderTarget(s, s, {
      type,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      colorSpace: THREE.NoColorSpace,
      anisotropy: 8,
    });
  const low1 = mk(256, THREE.HalfFloatType);
  const low2 = mk(256, THREE.HalfFloatType);
  const rtH = mk(size, THREE.HalfFloatType);
  const rtA = mk(size, THREE.UnsignedByteType);
  const rtB = mk(size, THREE.UnsignedByteType);
  const rtD = mk(grit, THREE.UnsignedByteType);
  const baker = createBaker(renderer, THREE);
  baker.run(FRAG_LOW, low1, { uOut: { value: 0 } });
  baker.run(FRAG_LOW, low2, { uOut: { value: 1 } });
  baker.run(FRAG_HEIGHT, rtH, { uSizePx: { value: size }, tLow1: { value: low1.texture }, tLow2: { value: low2.texture } });
  baker.run(FRAG_DERIVE, rtA, { tH: { value: rtH.texture }, uSizePx: { value: size }, uOut: { value: 0 } });
  baker.run(FRAG_DERIVE, rtB, { tH: { value: rtH.texture }, uSizePx: { value: size }, uOut: { value: 1 } });
  baker.run(FRAG_GRIT, rtD, { uSizePx: { value: grit } });
  baker.end();
  for (const rt of [low1, low2, rtH]) rt.dispose();
  return {
    tHideA: rtA.texture,
    tHideB: rtB.texture,
    tDetail: rtD.texture,
    dispose() {
      rtA.dispose();
      rtB.dispose();
      rtD.dispose();
    },
  };
}
