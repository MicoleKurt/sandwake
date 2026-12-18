/**
 * Screen-space sun shafts (bible 3.3), High and above.
 *
 * Half resolution. Each pixel marches towards the sun's screen position over the HDR scene,
 * accumulating sky radiance that is not blocked by geometry (depth = far), with exponential
 * decay. The result is a texture that the tone pass adds, scaled by dust and by how close
 * the sun is to the frame. Start offsets are jittered per pixel; the half-res bilinear
 * upsample hides the steps. Off at high sun by construction (`shaftWeight`).
 * @module fx/shafts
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

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uSun;        // sun position in uv (may be off screen)
uniform float uAspect;
uniform float uClampMax;
varying vec2 vUv;

float isSkyD( float d ) {
	#ifdef USE_REVERSED_DEPTH_BUFFER
		return d <= 0.0 ? 1.0 : 0.0;
	#else
		return d >= 1.0 ? 1.0 : 0.0;
	#endif
}

void main() {
	vec2 delta = ( vUv - uSun ) * ( 0.9 / float( SHAFT_SAMPLES ) );
	float jitter = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	vec2 p = vUv - delta * jitter;
	float illum = 1.0;
	vec3 acc = vec3( 0.0 );
	for ( int i = 0; i < SHAFT_SAMPLES; i ++ ) {
		p -= delta;
		vec2 q = clamp( p, vec2( 0.001 ), vec2( 0.999 ) );
		float sky = isSkyD( texture2D( tDepth, q ).r );
		vec3 s = min( texture2D( tColor, q ).rgb, vec3( uClampMax ) );
		// Weight by angular closeness to the sun so the whole blue sky does not stream.
		vec2 ds = ( q - uSun ) * vec2( uAspect, 1.0 );
		float near = exp( - dot( ds, ds ) * 18.0 );
		acc += s * sky * near * illum;
		illum *= 0.96;
	}
	gl_FragColor = vec4( acc * 0.04, 1.0 );
}
`;

/** Sun shaft pass: writes `this.texture` (HDR, half res), needs no swap. */
export class ShaftsPass extends Pass {
  /** @param {THREE.PerspectiveCamera} camera @param {number} samples */
  constructor(camera, samples = 24) {
    super();
    this.needsSwap = false;
    this.camera = camera;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.material = new THREE.ShaderMaterial({
      name: 'sandwake-shafts',
      defines: { SHAFT_SAMPLES: samples },
      uniforms: {
        tColor: { value: null },
        tDepth: { value: null },
        uSun: { value: new THREE.Vector2(0.5, 0.5) },
        uAspect: { value: 1 },
        uClampMax: { value: 6 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
    /** 0..1, set by post.js each frame; 0 skips the pass. */
    this.weight = 0;
    this._tmp = new THREE.Vector3();
  }

  get texture() {
    return this.rt.texture;
  }

  setSize(width, height) {
    this.rt.setSize(Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2)));
    this.material.uniforms.uAspect.value = width / Math.max(1, height);
  }

  /**
   * Sun screen position and visibility weight for this frame.
   * @param {THREE.Vector3} sunDir
   * @returns {number} weight 0..1 (sun near the frame and low)
   */
  aim(sunDir) {
    const p = this._tmp.copy(sunDir).multiplyScalar(1000).add(this.camera.position).project(this.camera);
    // Behind the camera: project() mirrors; treat as invisible.
    const fwd = this.camera.getWorldDirection(this._fwd || (this._fwd = new THREE.Vector3()));
    const facing = fwd.dot(sunDir);
    this.material.uniforms.uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
    const off = Math.max(Math.abs(p.x), Math.abs(p.y));
    const inFrame = facing > 0 ? 1 - Math.min(1, Math.max(0, (off - 1) / 0.6)) : 0;
    const elevDeg = (Math.asin(Math.max(-1, Math.min(1, sunDir.y))) * 180) / Math.PI;
    const elevW = Math.min(1, Math.max(0, (elevDeg + 2) / 2)) * (1 - Math.min(1, Math.max(0, (elevDeg - 25) / 10)));
    return inFrame * elevW;
  }

  render(renderer, writeBuffer, readBuffer) {
    if (this.weight <= 0.001 || !readBuffer.depthTexture) return;
    const u = this.material.uniforms;
    u.tColor.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    this.quad.render(renderer);
    renderer.setRenderTarget(prev);
  }

  dispose() {
    this.rt.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
