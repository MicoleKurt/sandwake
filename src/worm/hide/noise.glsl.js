/**
 * GLSL noise shared by the Waker's hide bakes (body map and skin tile): gradient noise from a
 * small table of random unit vectors, periodic on either axis. The table (built from a seeded
 * integer hash) keeps the bakes identical on every GPU and, more important, keeps the bake
 * shaders small: hashing in the shader took a minute to compile through ANGLE.
 * @module worm/hide/noise.glsl
 */
export const HIDE_BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }
`;

export const HIDE_NOISE_GLSL = /* glsl */ `
precision highp float;
precision highp int;
varying vec2 vUv;
uniform highp sampler2D tRnd;
// Table entry for a cell: xy random unit vector, zw two random numbers 0..1.
vec4 hkCell( vec2 c, vec2 per, float seed ) {
	c -= per * floor( c / per );
	return texelFetch( tRnd, ivec2( c + vec2( seed * 37.0, seed * 101.0 ) ) & 255, 0 );
}
// Gradient noise, about -1 to 1. per: period in cells on each axis (4096 = none).
float hkN( vec2 p, vec2 per, float seed ) {
	vec2 i = floor( p );
	vec2 f = p - i;
	vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	float a = dot( hkCell( i, per, seed ).xy, f );
	float b = dot( hkCell( i + vec2( 1.0, 0.0 ), per, seed ).xy, f - vec2( 1.0, 0.0 ) );
	float c = dot( hkCell( i + vec2( 0.0, 1.0 ), per, seed ).xy, f - vec2( 0.0, 1.0 ) );
	float d = dot( hkCell( i + 1.0, per, seed ).xy, f - 1.0 );
	return 1.5 * mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
// Three octaves, 0 to 1 (mean 0.5).
float hkFbm( vec2 p, vec2 per, float seed ) {
	float s = 0.0;
	float a = 0.57;
	for ( int i = 0; i < 3; i ++ ) {
		s += a * hkN( p, per, seed + float( i ) );
		p *= 2.0; per *= 2.0; a *= 0.5;
	}
	return clamp( 0.5 + 0.62 * s, 0.0, 1.0 );
}
`;

const hash = (x, y, k) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(k, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 15), 2654435761);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/**
 * A full-screen pass runner for one-off bakes. Restores the renderer's target and state.
 * @param {import('three').WebGLRenderer} renderer
 * @param {typeof import('three')} THREE
 */
export function createBaker(renderer, THREE) {
  const N = 256;
  const data = new Float32Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const a = 2 * Math.PI * hash(x, y, 1);
      const o = (y * N + x) * 4;
      data[o] = Math.cos(a);
      data[o + 1] = Math.sin(a);
      data[o + 2] = hash(x, y, 2);
      data[o + 3] = hash(x, y, 3);
    }
  }
  const rnd = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.FloatType);
  rnd.minFilter = rnd.magFilter = THREE.NearestFilter;
  rnd.needsUpdate = true;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  renderer.autoClear = true;
  return {
    /** @param {string} frag @param {import('three').WebGLRenderTarget} target @param {Record<string, {value: any}>} [uniforms] */
    run(frag, target, uniforms = {}) {
      const mat = new THREE.ShaderMaterial({ vertexShader: HIDE_BAKE_VERT, fragmentShader: frag, uniforms: { ...uniforms, tRnd: { value: rnd } }, depthTest: false, depthWrite: false });
      quad.material = mat;
      renderer.setRenderTarget(target);
      renderer.render(scene, cam);
      mat.dispose();
    },
    end() {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      quad.geometry.dispose();
      rnd.dispose();
    },
  };
}
