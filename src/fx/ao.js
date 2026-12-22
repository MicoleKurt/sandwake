/**
 * Screen-space ambient occlusion from the scene depth buffer alone (no extra scene pass).
 *
 * Half resolution: a 12-sample (High) / 16-sample (Ultra) Alchemy-style obscurance estimate
 * in two world-sized discs sharing the samples (v2-light step 5): even samples within 1.2 m
 * (boots, pebbles, camp props), odd ones within a tenth of the distance, 2.5-18 m (the Waker,
 * boulders, plinths). Samples are spread by sqrt; normals are rebuilt from depth. The disc is rotated by interleaved-gradient noise on a 4x4 tile
 * and one 4x4 depth-aware box blur removes that tile exactly (no stipple, no screen-locked
 * grain). Samples beyond the radius fall off, so there are no halos around silhouettes, and
 * only geometry rising ~5 deg above the tangent plane occludes, so flat sand stays clean.
 * A multi-bounce lift (bright desert surroundings bounce light into creases) replaces a
 * squared AO, so contacts read 15-40% darker, never black.
 * The pass only writes its AO texture (`texture`); the tone pass (post.js) multiplies it in,
 * as ambient occlusion: full in shade, only the sky's share of the light in the sun.
 * @module fx/ao
 */
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const DEPTH_FN = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjInv;
vec3 viewPosAt( vec2 uv, float d ) {
	#ifdef USE_REVERSED_DEPTH_BUFFER
		vec4 c = vec4( uv * 2.0 - 1.0, d, 1.0 );
	#else
		vec4 c = vec4( vec3( uv, d ) * 2.0 - 1.0, 1.0 );
	#endif
	vec4 v = uProjInv * c;
	return v.xyz / v.w;
}
bool isSky( float d ) {
	#ifdef USE_REVERSED_DEPTH_BUFFER
		return d <= 0.0;
	#else
		return d >= 1.0;
	#endif
}
`;

const AO_FRAG = /* glsl */ `
precision highp float;
${DEPTH_FN}
uniform vec2 uFullTexel;
uniform float uRadius;
uniform float uProjScale; // pixels (in uv units) per metre at 1 m depth
uniform float uIntensity;
uniform float uFadeFar;
varying vec2 vUv;

void main() {
	float d = texture2D( tDepth, vUv ).r;
	if ( isSky( d ) ) { gl_FragColor = vec4( 1.0 ); return; }
	vec3 P = viewPosAt( vUv, d );
	float dist = -P.z;
	if ( dist > uFadeFar ) { gl_FragColor = vec4( 1.0 ); return; }
	// Normal from depth: pick the smaller-difference neighbour on each axis (no edge smear).
	vec3 pl = viewPosAt( vUv - vec2( uFullTexel.x, 0.0 ), texture2D( tDepth, vUv - vec2( uFullTexel.x, 0.0 ) ).r );
	vec3 pr = viewPosAt( vUv + vec2( uFullTexel.x, 0.0 ), texture2D( tDepth, vUv + vec2( uFullTexel.x, 0.0 ) ).r );
	vec3 pb = viewPosAt( vUv - vec2( 0.0, uFullTexel.y ), texture2D( tDepth, vUv - vec2( 0.0, uFullTexel.y ) ).r );
	vec3 pt = viewPosAt( vUv + vec2( 0.0, uFullTexel.y ), texture2D( tDepth, vUv + vec2( 0.0, uFullTexel.y ) ).r );
	vec3 dx = abs( pr.z - P.z ) < abs( P.z - pl.z ) ? pr - P : P - pl;
	vec3 dy = abs( pt.z - P.z ) < abs( P.z - pb.z ) ? pt - P : P - pb;
	vec3 N = normalize( cross( dx, dy ) );

	vec2 rad = vec2( uRadius, clamp( 0.10 * dist, 2.5, 18.0 ) );
	vec2 rUv = clamp( rad * uProjScale / dist, 2.0 * uFullTexel.x, 0.15 );
	// Interleaved gradient noise on a 4x4 tile (the blur below averages exactly one tile).
	vec2 tile = mod( floor( gl_FragCoord.xy ), 4.0 );
	float ang = fract( 52.9829189 * fract( dot( tile, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
	float bias = 0.01 + 0.0015 * dist;
	float occ = 0.0;
	for ( int i = 0; i < AO_SAMPLES; i ++ ) {
		float t = sqrt( ( float( i ) + 0.5 ) / float( AO_SAMPLES ) );
		float a = ang + float( i ) * 2.39996;
		bool wide = ( i & 1 ) == 1;
		float R = wide ? rad.y : rad.x;
		vec2 off = vec2( cos( a ), sin( a ) ) * ( wide ? rUv.y : rUv.x ) * t;
		off.x *= uFullTexel.x / uFullTexel.y;
		vec2 suv = vUv + off;
		float sd = texture2D( tDepth, suv ).r;
		if ( isSky( sd ) ) continue;
		vec3 S = viewPosAt( suv, sd );
		vec3 v = S - P;
		float vv = dot( v, v );
		float vn = dot( v, N );
		float fall = max( 0.0, 1.0 - vv / ( R * R ) );
		// Thickness: a sample more than about half the disc nearer the camera belongs to a foreground object, not
		// to geometry around this point (kills the halo on ground seen behind a figure).
		fall *= 1.0 - smoothstep( 0.25 * R, 0.5 * R, S.z - P.z );
		// Ignore very shallow concavities (terrain triangle folds): only geometry rising more
		// than ~5 deg above the tangent plane occludes.
		occ += max( 0.0, vn - 0.08 * sqrt( vv ) - bias ) / ( vv + 0.02 ) * fall * ( R / 2.5 );
	}
	float ao = clamp( 1.0 - uIntensity * 2.0 * occ / float( AO_SAMPLES ), 0.0, 1.0 );
	// Multi-bounce lift: the bright sand around a crease bounces light back into it.
	ao = ao / ( 1.0 - 0.5 * ( 1.0 - ao ) );
	ao = mix( ao, 1.0, smoothstep( uFadeFar * 0.6, uFadeFar, dist ) );
	gl_FragColor = vec4( ao, -P.z, 0.0, 1.0 );
}
`;

const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tAO;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
	// 4x4 depth-aware box: covers every phase of the 4x4 noise tile exactly once.
	vec2 c = texture2D( tAO, vUv ).rg;
	float sum = 0.0;
	float wsum = 0.0;
	for ( int j = -2; j <= 1; j ++ ) {
		for ( int i = -2; i <= 1; i ++ ) {
			vec2 s = texture2D( tAO, vUv + uStep * vec2( float( i ), float( j ) ) ).rg;
			float w = max( 0.0, 1.0 - abs( s.g - c.g ) / ( 0.04 * c.g + 0.05 ) ) + 1e-4;
			sum += s.r * w;
			wsum += w;
		}
	}
	gl_FragColor = vec4( sum / wsum, c.g, 0.0, 1.0 );
}
`;

/** Ambient occlusion pass: writes `this.texture` (R = AO, 1 = open), needs no swap. */
export class AOPass extends Pass {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {{ samples?: number, radius?: number, intensity?: number, fadeFar?: number }} [opts] radius: the near disc, metres
   */
  constructor(camera, opts = {}) {
    super();
    this.needsSwap = false;
    this.camera = camera;
    const rtOpts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    this.rtA = new THREE.WebGLRenderTarget(1, 1, rtOpts);
    this.rtB = new THREE.WebGLRenderTarget(1, 1, rtOpts);
    this.aoMaterial = new THREE.ShaderMaterial({
      name: 'sandwake-ao',
      defines: { AO_SAMPLES: opts.samples ?? 12 },
      uniforms: {
        tDepth: { value: null },
        uProjInv: { value: new THREE.Matrix4() },
        uFullTexel: { value: new THREE.Vector2() },
        uRadius: { value: opts.radius ?? 1.2 },
        uProjScale: { value: 1 },
        uIntensity: { value: opts.intensity ?? 0.6 },
        uFadeFar: { value: opts.fadeFar ?? 420 },
      },
      vertexShader: VERT,
      fragmentShader: AO_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMaterial = new THREE.ShaderMaterial({
      name: 'sandwake-ao-blur',
      uniforms: { tAO: { value: null }, uStep: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.aoMaterial);
    this.width = 1;
    this.height = 1;
  }

  /** AO texture (R channel), half resolution. */
  get texture() {
    return this.rtB.texture;
  }

  setSize(width, height) {
    this.width = width;
    this.height = height;
    const w = Math.max(1, Math.round(width / 2));
    const h = Math.max(1, Math.round(height / 2));
    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
  }

  render(renderer, writeBuffer, readBuffer) {
    const depth = readBuffer.depthTexture;
    if (!depth) return;
    const u = this.aoMaterial.uniforms;
    u.tDepth.value = depth;
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uFullTexel.value.set(1 / this.width, 1 / this.height);
    // uv units per metre at unit distance (vertical), for the world-sized disc.
    u.uProjScale.value = 0.5 * this.camera.projectionMatrix.elements[5];
    const prevRT = renderer.getRenderTarget();
    this.quad.material = this.aoMaterial;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
    const b = this.blurMaterial.uniforms;
    this.quad.material = this.blurMaterial;
    b.tAO.value = this.rtA.texture;
    b.uStep.value.set(1 / this.rtA.width, 1 / this.rtA.height);
    renderer.setRenderTarget(this.rtB);
    this.quad.render(renderer);
    renderer.setRenderTarget(prevRT);
  }

  dispose() {
    this.rtA.dispose();
    this.rtB.dispose();
    this.aoMaterial.dispose();
    this.blurMaterial.dispose();
    this.quad.dispose();
  }
}
