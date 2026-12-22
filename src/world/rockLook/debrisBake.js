/**
 * Broken rock under cliffs (docs/notes/v2-rocks.md R2): one 4.8 m tile of angular clasts in
 * three size classes, the smaller ones lying in the gaps of the larger, baked once on the GPU.
 *
 * Channels: RG slope / 4 + 0.5, B height ((h + 0.05) / 0.4), A tone of the clast (0.25 .. 1,
 * its own per stone; 0 in the fines between them). The shader floods it with sand up to a
 * level that rises toward the toe of the apron, so stones sink into the sand by their size.
 * @module world/rockLook/debrisBake
 */
import * as THREE from 'three';

/** Tile size, metres. */
export const DEBRIS_TILE_M = 4.8;
/** Slope decode gain. */
export const DEBRIS_SLOPE = 4.0;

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
uniform int uTaps;
float h21( vec2 q ) {
	vec3 p3 = fract( vec3( q.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float vn( vec2 p, float per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = h21( mod( i, per ) );
	float b = h21( mod( i + vec2( 1.0, 0.0 ), per ) );
	float c = h21( mod( i + vec2( 0.0, 1.0 ), per ) );
	float d = h21( mod( i + vec2( 1.0, 1.0 ), per ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
// Clasts of one size class: cells of a jittered lattice cut to polygons by their neighbours
// (true edge distance), each with its own tilt and one break across it. x height (m), y tone.
vec2 clasts( vec2 uv, float per, float keep, float tall ) {
	vec2 p = uv * per;
	vec2 i = floor( p ), f = fract( p );
	float best = 8.0;
	vec2 mr = vec2( 0.0 ), mg = vec2( 0.0 );
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			vec2 r = g + 0.08 + 0.84 * vec2( h21( c + 1.3 ), h21( c + 19.19 ) ) - f;
			float d = dot( r, r );
			if ( d < best ) { best = d; mr = r; mg = g; }
		}
	}
	vec2 c0 = mod( i + mg, per );
	float edge = 8.0;
	for ( int y = -2; y <= 2; y++ ) {
		for ( int x = -2; x <= 2; x++ ) {
			vec2 g = mg + vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			vec2 r = g + 0.08 + 0.84 * vec2( h21( c + 1.3 ), h21( c + 19.19 ) ) - f;
			vec2 dv = r - mr;
			if ( dot( dv, dv ) > 1e-4 ) edge = min( edge, dot( 0.5 * ( mr + r ), normalize( dv ) ) );
		}
	}
	float h1 = h21( c0 + 31.7 );
	if ( h1 > keep ) return vec2( 0.0 );
	float gap = 0.03 + 0.22 * h21( c0 + 5.1 );
	float e = edge - gap;
	if ( e <= 0.0 ) return vec2( 0.0 );
	vec2 t = vec2( h21( c0 + 7.3 ), h21( c0 + 9.9 ) ) - 0.5;
	float s = tall * ( 0.45 + 0.55 * h21( c0 + 3.7 ) );
	// Steep broken sides, a flat top tilted its own way, one corner struck off.
	float a = 6.283 * h21( c0 + 13.1 );
	float cut = 0.22 + 0.25 * h21( c0 + 15.3 ) - dot( -mr, vec2( cos( a ), sin( a ) ) );
	float top = min( 0.6 + dot( -mr, t ) * 1.5, 0.45 + 1.3 * cut );
	float h = s * max( 0.05, min( e * 5.0, top ) );
	return vec2( h, 0.25 + 0.75 * h21( c0 + 21.0 ) );
}
float debris( vec2 uv, out float tone ) {
	uv = fract( uv );
	vec2 w = ( vec2( vn( uv * 30.0, 30.0 ), vn( uv * 30.0 + 5.0, 30.0 ) ) - 0.5 ) * 0.006;
	float fines = 0.02 * vn( uv * 9.0, 9.0 ) + 0.008 * vn( uv * 120.0, 120.0 );
	vec2 a = clasts( uv + w, 11.0, 0.42, 0.34 );
	vec2 b = clasts( uv + w * 0.6 + 0.37, 31.0, 0.6, 0.12 );
	vec2 c = clasts( uv + 0.71, 97.0, 0.72, 0.035 );
	float h = fines;
	tone = 0.0;
	if ( c.x > 0.004 ) { h += c.x; tone = c.y; }
	if ( b.x > h ) { h = b.x; tone = b.y; }
	if ( a.x > h ) { h = a.x; tone = a.y; }
	return h + 0.006 * vn( uv * 200.0, 200.0 ) * step( 0.1, tone );
}
void main() {
	float e = 1.0 / uRes;
	float tone = 0.0, h = 0.0, hx = 0.0, hy = 0.0;
	for ( int k = 0; k < uTaps; k++ ) {
		vec2 o = k == 0 ? vec2( 0.0 ) : k == 1 ? vec2( e, 0.0 ) : k == 2 ? vec2( -e, 0.0 ) : k == 3 ? vec2( 0.0, e ) : vec2( 0.0, -e );
		float t = 0.0;
		float s = debris( vUv + o, t );
		if ( k == 0 ) { h = s; tone = t; }
		else if ( k == 1 ) hx = s;
		else if ( k == 2 ) hx -= s;
		else if ( k == 3 ) hy = s;
		else hy -= s;
	}
	vec2 s = vec2( hx, hy ) / ( 2.0 * e * ${DEBRIS_TILE_M.toFixed(1)} );
	gl_FragColor = vec4( clamp( s / ${DEBRIS_SLOPE.toFixed(1)} + 0.5, 0.0, 1.0 ), clamp( ( h + 0.05 ) / 0.4, 0.0, 1.0 ), tone );
}
`;

/**
 * Bake the debris tile (GPU, once), in strips.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} [size]
 * @returns {THREE.WebGLRenderTarget}
 */
export function bakeDebris(renderer, size = 1024) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uRes: { value: size }, uTaps: { value: 5 } },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  return bakeStrips(renderer, mat, size, size, 8);
}

/**
 * Draw a bake material over a new mipmapped, repeating RGBA8 target in horizontal strips, so
 * no single draw holds an integrated GPU for long.
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.ShaderMaterial} mat disposed afterwards
 * @param {number} width
 * @param {number} height
 * @param {number} strips
 * @returns {THREE.WebGLRenderTarget}
 */
export function bakeStrips(renderer, mat, width, height, strips) {
  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
  });
  rt.texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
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
  for (let s = 0; s < strips; s++) {
    const y0 = Math.round((s / strips) * height);
    const y1 = Math.round(((s + 1) / strips) * height);
    rt.scissor.set(0, y0, width, y1 - y0);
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
