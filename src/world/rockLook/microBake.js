/**
 * Micro detail bake for rock ground (docs/specs/scenery-realism.md P2): a tileable
 * 1024 x 1024 sandstone surface, 2.6 m per tile (2.5 mm per texel), baked once on the GPU.
 *
 * Compared with the shared detail map in rockMaterial.js:
 *  - relief range about 4 cm (was 1.2 cm), so the detail normal shades;
 *  - grain at 4-7 mm with 4 mm of relief;
 *  - exfoliation steps: 3 mm risers along ragged contours, in patches;
 *  - irregular pits in clusters (two thirds of the stone has none): random aspect,
 *    orientation and depth, ragged rims, a third of them in lines along the bedding;
 *  - spall scars on about 8% of the cells: one sharp arc, feathered to nothing below;
 *  - hairline cracks at half the old width.
 * Channels: RG slope / 3 + 0.5, B height ((h + 0.03) / 0.06), A cavity.
 * @module world/rockLook/microBake
 */
import * as THREE from 'three';

/** Slope encoding gain (decode: (t.xy - 0.5) * MICRO_SLOPE). */
export const MICRO_SLOPE = 3.0;
/** World size of one micro tile, metres (same as the shared detail tile). */
export const MICRO_TILE_M = 2.6;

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
uniform float uRes;
uniform float uTile;

// Sine-free hash (stable for large lattice coordinates: no stripes at 900 cells per tile).
float h21( vec2 q ) {
	vec3 p3 = fract( vec3( q.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float vnoise( vec2 p, float per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = h21( mod( i, per ) );
	float b = h21( mod( i + vec2( 1.0, 0.0 ), per ) );
	float c = h21( mod( i + vec2( 0.0, 1.0 ), per ) );
	float d = h21( mod( i + vec2( 1.0, 1.0 ), per ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
float fbm( vec2 p, float per, int oct ) {
	float s = 0.0, a = 0.5, n = 0.0;
	for ( int i = 0; i < 6; i++ ) {
		if ( i >= oct ) break;
		s += a * vnoise( p, per );
		n += a;
		p *= 2.0; per *= 2.0; a *= 0.5;
	}
	return s / n;
}
// Voronoi: x = F1, y = F2, z = cell id; rv = vector from p to the nearest site (cell units).
vec4 voro( vec2 p, float per, out vec2 rv ) {
	vec2 i = floor( p ), f = fract( p );
	float f1 = 8.0, f2 = 8.0, id = 0.0;
	rv = vec2( 0.0 );
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			vec2 o = vec2( h21( c ), h21( c + 19.19 ) );
			vec2 r = g + o - f;
			float d = dot( r, r );
			if ( d < f1 ) { f2 = f1; f1 = d; id = h21( c + 7.7 ); rv = r; }
			else if ( d < f2 ) { f2 = d; }
		}
	}
	return vec4( sqrt( f1 ), sqrt( f2 ), id, 0.0 );
}
// Pits: per cell an irregular hollow with random size, aspect, angle and depth (cells of
// 'per'). They come in clusters: a low-frequency mask leaves two thirds of the stone bare.
float pits( vec2 uv, float per, float prob, out float cavOut ) {
	vec2 p = uv * per;
	vec2 i = floor( p ), f = fract( p );
	float depth = 0.0;
	cavOut = 0.0;
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			float pr = h21( c + 3.1 );
			float pm = smoothstep( 0.55, 0.62, fbm( ( c + 0.5 ) / per * 3.0 + 4.7, 3.0, 2 ) );
			// A third of the pits line up along the bedding (rows of cells).
			float row = step( 0.82, h21( vec2( 0.0, c.y ) + 5.3 ) );
			float on = step( pr, prob * pm * ( 1.0 + 2.5 * row ) );
			vec2 o = vec2( h21( c ), h21( c + 19.19 ) );
			vec2 r = g + o - f;
			float ang = h21( c + 11.3 ) * 3.1416 + row * 1.4;
			float asp = 0.35 + 0.65 * h21( c + 2.7 );
			float sz = h21( c + 8.9 );
			float rad = 0.07 + 0.42 * sz * sz * sz;
			vec2 q = vec2( cos( ang ) * r.x + sin( ang ) * r.y, -sin( ang ) * r.x + cos( ang ) * r.y );
			q.y /= asp;
			// Ragged rim: the outline is broken by noise, so no pit is an oval.
			float d = length( q ) / rad + 0.5 * ( vnoise( ( uv + c * 0.37 ) * per * 5.0, per * 5.0 ) - 0.5 );
			float k = on * ( 1.0 - smoothstep( 0.78, 1.0, d ) );
			float dep = ( 0.3 + 0.7 * h21( c + 4.4 ) ) * 0.006;
			depth = max( depth, k * dep * ( 0.75 + 0.25 * ( 1.0 - d ) ) );
			cavOut = max( cavOut, k );
		}
	}
	return depth;
}
// v2-props S1 4.3: fractures are straight segments 5-40 cm long in two sets (the bedding
// direction +-15 degrees), some with an en-echelon partner stepped 4-6 cm sideways; none
// wanders. Cells of 1/8 tile (32.5 cm), one candidate per cell, in patches.
float fractures( vec2 uv ) {
	const float per = 8.0;
	vec2 p = uv * per;
	vec2 i = floor( p ), f = fract( p );
	float c = 0.0;
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 cc = mod( i + g, per );
			float on = step( h21( cc + 1.7 ), 0.6 );
			vec2 o = vec2( h21( cc + 4.1 ), h21( cc + 9.3 ) );
			float ang = 0.35 + ( h21( cc + 2.2 ) < 0.5 ? -0.26 : 0.26 ) + ( h21( cc + 6.6 ) - 0.5 ) * 0.14;
			vec2 dir = vec2( cos( ang ), sin( ang ) );
			vec2 nrm = vec2( -dir.y, dir.x );
			float len = 0.15 + 1.1 * h21( cc + 5.5 );
			for ( int k = 0; k < 2; k++ ) {
				// k = 1: the en-echelon partner, beyond the end and stepped sideways.
				float kk = float( k );
				float side = h21( cc + 8.1 ) < 0.5 ? -1.0 : 1.0;
				vec2 ctr = g + o + kk * ( dir * len * 0.8 + nrm * side * 0.15 );
				float L = len * ( 1.0 - 0.45 * kk );
				float onK = on * ( kk < 0.5 ? 1.0 : step( 0.5, h21( cc + 3.3 ) ) );
				vec2 r = f - ctr;
				float t = dot( r, dir );
				float u = clamp( abs( t ) / ( 0.5 * L ), 0.0, 1.0 );
				float d = length( r - dir * clamp( t, -0.5 * L, 0.5 * L ) );
				float w = ( 0.006 + 0.008 * h21( cc + 7.4 + kk ) ) * sqrt( max( 1.0 - u * u, 0.0 ) );
				c = max( c, onK * ( 1.0 - smoothstep( 0.4 * w, w + 0.004, d ) ) );
			}
		}
	}
	return c;
}
float microH( vec2 uv, out float cav ) {
	vec2 w = vec2( fbm( uv * 5.0, 5.0, 3 ), fbm( uv * 5.0 + vec2( 5.2, 1.3 ), 5.0, 3 ) ) - 0.5;
	float lumps = fbm( uv * 3.0 + w * 0.4, 3.0, 5 );
	float knobs = fbm( uv * 22.0 + w * 2.0, 22.0, 3 );
	// Grain: 4-7 mm clumps of grains (400 and 700 cells over 2.6 m), 4 mm of relief.
	float grain = vnoise( uv * 400.0, 400.0 ) * 0.55 + vnoise( uv * 700.0 + 3.7, 700.0 ) * 0.45;
	// Exfoliation: in patches the surface steps down across thin beds, with sharp 3 mm
	// risers along ragged, open contours (the layered look of weathered sandstone).
	// v2-props S1: the steps follow the bedding (nearly straight, integer slope so the tile
	// still wraps), not the contours of the lumps (those read as curly doodles at low sun).
	float bedF = uv.y * 11.0 + uv.x * 2.0 + 2.2 * fbm( uv * 2.0 + 2.2, 2.0, 3 ) + 0.3 * fbm( uv * 9.0 + 5.1, 9.0, 2 ) + 0.1 * knobs;
	float bedT = fract( bedF );
	float sheetM = smoothstep( 0.58, 0.66, fbm( uv * 4.0 + 6.6, 4.0, 3 ) );
	float riser = smoothstep( 0.965, 1.0, bedT );
	float sheets = ( riser - bedT ) * sheetM;
	// Spall scars: on about 8% of the cells, a shallow flake with a sharp arc on its upper
	// side that feathers to nothing on the lower one (never a closed outline); sizes from a
	// second, coarser cell set.
	vec2 sr;
	vec4 sp = voro( uv * 7.0 + w * 0.6, 7.0, sr );
	float spOn = step( 0.92, sp.z );
	float spBig = h21( mod( floor( uv * 3.0 ), 3.0 ) + 23.0 );
	float spA = sp.z * 61.0;
	vec2 sq = vec2( -cos( spA ) * sr.x - sin( spA ) * sr.y, sin( spA ) * sr.x - cos( spA ) * sr.y );
	sq /= ( 0.15 + 0.25 * spBig ) * vec2( 1.0, 0.55 + 0.35 * fract( sp.z * 17.0 ) );
	float spD = length( sq ) + 0.3 * ( fbm( uv * 60.0 + 4.0, 60.0, 2 ) - 0.5 );
	float scar = spOn * ( 1.0 - smoothstep( 0.9, 1.0, spD ) ) * smoothstep( -0.9, 0.45, sq.y ) * smoothstep( 0.0, 0.12, sp.y - sp.x );
	float spall = scar * 0.005 * ( 0.4 + 0.6 * smoothstep( -1.0, 1.0, sq.y ) );
	// Straight fractures in patches (v2-props S1: was wandering Voronoi hairlines).
	float m1 = smoothstep( 0.55, 0.68, fbm( uv * 3.0 + 9.1, 3.0, 2 ) );
	float c1 = fractures( uv ) * m1;
	// Tafoni: dense clusters of hollows where the cluster mask is on, many small and a few
	// large (v2-props S1: was sparse same-size ovals everywhere).
	float pc1, pc2;
	float p1 = pits( uv, 26.0, 0.07, pc1 );
	float p2 = pits( uv + 0.31, 61.0, 0.11, pc2 );
	cav = clamp( pc1 * 0.8 + pc2 * 0.6 + c1 * 0.6 + scar * 0.2 + riser * sheetM * 0.35 + ( 0.42 - lumps ) * 0.5 + ( 0.5 - grain ) * 0.25, 0.0, 1.0 );
	return 0.024 * ( lumps - 0.5 ) + 0.006 * ( knobs - 0.5 ) + 0.004 * ( grain - 0.5 ) + 0.003 * sheets - spall - 0.0012 * c1 - p1 - p2;
}
void main() {
	vec2 uv = vUv;
	float e = 1.0 / uRes;
	float cav = 0.0;
	float dummy = 0.0;
	float h = microH( uv, cav );
	float hx = microH( uv + vec2( e, 0.0 ), dummy ) - microH( uv - vec2( e, 0.0 ), dummy );
	float hy = microH( uv + vec2( 0.0, e ), dummy ) - microH( uv - vec2( 0.0, e ), dummy );
	vec2 slope = vec2( hx, hy ) / ( 2.0 * e * uTile );
	gl_FragColor = vec4( clamp( slope / ${MICRO_SLOPE.toFixed(1)} + 0.5, 0.0, 1.0 ), clamp( ( h + 0.03 ) / 0.06, 0.0, 1.0 ), cav );
}
`;

/**
 * Bake the micro detail texture (GPU, once). Rendered in four strips so no single draw
 * holds the GPU for long on integrated graphics.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} [size]
 * @returns {THREE.WebGLRenderTarget}
 */
export function bakeMicroDetail(renderer, size = 1024) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
  });
  rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uRes: { value: size }, uTile: { value: MICRO_TILE_M } },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  const prevScissor = renderer.getScissorTest();
  renderer.autoClear = false;
  renderer.setRenderTarget(rt);
  renderer.setScissorTest(true);
  const strips = 4;
  for (let s = 0; s < strips; s++) {
    const y0 = Math.round((s / strips) * size);
    const y1 = Math.round(((s + 1) / strips) * size);
    rt.scissor.set(0, y0, size, y1 - y0);
    rt.scissorTest = true;
    renderer.render(scene, cam);
  }
  rt.scissorTest = false;
  renderer.setScissorTest(prevScissor);
  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAuto;
  quad.geometry.dispose();
  mat.dispose();
  return rt;
}
