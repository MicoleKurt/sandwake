/**
 * Streaming storm air (spec item 3): view-facing slices at fixed distances, each standing for
 * the slab of air around it, all sampling one wind-aligned field stretched about 6:1 along the
 * wind and sheared with height. A slice carries the air's own in-scattered colour (the same
 * function the fog uses), and the density changes what the eye sees: a dense band is brighter
 * and warmer toward the sun, dimmer and redder away from it, and closes the view; a lull opens
 * it. Never a dark blot. Upwind of an arriving front every slice is solid dust, so the land
 * behind the wall is gone before the wall is. The nearest slice stands between the lens and
 * the Caller and is drawn last.
 * @module world/weatherLook/stormAir
 */
import * as THREE from 'three';
import { makeLookMaterial } from './dustKit.js';

const VERT = /* glsl */ `
attribute vec2 aSlice;   // distance m, optical thickness factor
uniform vec2 uTanHalf;
varying vec3 vWorld;
varying float vDist;
varying float vTau;
#include <fog_pars_vertex>
void main() {
	float D = aSlice.x;
	vec4 mvPosition = vec4( position.xy * uTanHalf * D * 1.02, -D, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vWorld = ( mvPosition.xyz - viewMatrix[ 3 ].xyz ) * mat3( viewMatrix );
	vDist = D;
	vTau = aSlice.y;
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform vec3 uGround;    // ground height under the camera, slope x, slope z
uniform float uBetaX;    // extra extinction (1/m) carried by the dense bands
uniform float uPeak;     // alpha cap
uniform vec2 uFront;     // nose line s (field metres), weight 0..1 of the solid dust behind it
varying vec3 vWorld;
varying float vDist;
varying float vTau;
#include <fog_pars_fragment>
float sat( float v ) { return clamp( v, 0.0, 1.0 ); }
void main() {
	vec3 p = vWorld;
	vec3 rd = normalize( p - cameraPosition );
	vec2 rel = p.xz - cameraPosition.xz;
	float hy = p.y - ( uGround.x + dot( rel, uGround.yz ) );
	vec2 sr = fieldSR( p.xz );
	vec2 uv1 = vec2( ( sr.x - uFlowAirA ) / 384.0, sr.y / 64.0 + hy / 36.0 );
	vec2 uv2 = vec2( ( sr.x - uFlowAirB ) / 128.0, sr.y / 16.0 - hy / 16.0 );
	float n = 0.65 * flowAt( uv1 ).r + 0.35 * flowAt( uv2 ).r;
	float g = gustAt( p.xz );
	// Bands with an edge: wide and dense in a gust, thin threads in a lull.
	float rho = smoothstep( 0.5 - 0.3 * g, 0.64, n ) * ( 0.5 + 0.5 * exp( -max( hy, 0.0 ) / 25.0 ) );
	// Behind the face of an arriving front (foot held back, nose at 90 m, leaning back above).
	float fx = clamp( hy / 620.0, 0.0, 1.0 );
	float face = 620.0 * ( fx < 0.14 ? 0.6 * ( 0.14 - fx ) : 0.9 * ( fx - 0.14 ) * ( fx - 0.14 ) );
	float solid = uFront.y * smoothstep( 6.0, -14.0, sr.x - ( uFront.x - face ) + 22.0 * ( n - 0.5 ) );
	rho = max( rho, solid );
	// Distance along the view ray to the ground plane: fade where the ground is just behind.
	float denom = rd.y - uGround.y * rd.x - uGround.z * rd.z;
	float h0 = cameraPosition.y - uGround.x;
	float tg = denom < -1e-4 ? h0 / -denom : 1e5;
	float gfade = smoothstep( vDist, vDist * 1.5 + 2.0, tg );
	float a = min( ( 1.0 - exp( -uBetaX * vTau * rho * ( 1.0 + 3.0 * solid ) ) ) * gfade, max( uPeak, solid ) );
	if ( a < 0.003 ) discard;
	vec3 col = vec3( 0.5 );
	#ifdef USE_FOG
		float m = dot( rd, swFogSun.xyz );
		col = mix( fogColor, swFogSunColor.rgb, pow( sat( m * 0.5 + 0.5 ), 6.0 ) ) + swFogGlow.rgb * pow( max( m, 0.0 ), 24.0 );
		// Denser dust scatters more light toward the eye when the sun is behind it and lets less
		// through when the sun is behind the viewer: brighter one way, dimmer and redder the other.
		float sunward = smoothstep( 0.3, 0.9, pow( sat( m * 0.5 + 0.5 ), 6.0 ) );
		float band = rho * ( 1.0 - solid );
		col *= mix( mix( 1.06, 0.76, band ), mix( 0.84, 1.3, band ), sunward );
		col = mix( col, col * vec3( 1.06, 0.96, 0.86 ), band * ( 1.0 - sunward ) );
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 * @param {THREE.Vector3} ground shared ground plane under the camera
 */
export function createStormAir(ctx, tier, ground) {
  const { scene, camera } = ctx;
  const tanHalf = new THREE.Vector2(1, 1);
  const front = new THREE.Vector2(0, 0);
  const uniforms = { uGround: { value: ground }, uTanHalf: { value: tanHalf }, uBetaX: { value: 0 }, uPeak: { value: 0.85 }, uFront: { value: front } };
  const nearUniforms = { ...uniforms, uPeak: { value: 0.25 }, uFront: { value: new THREE.Vector2(0, 0) } };
  const quad = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  const mkGeo = (n) => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(quad, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aSlice', new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 2), 2));
    return g;
  };
  let farGeo = mkGeo(6);
  const nearGeo = mkGeo(1);
  const mat = makeLookMaterial({ name: 'storm-air-look', vertexShader: VERT, fragmentShader: FRAG, uniforms });
  const nearMat = makeLookMaterial({ name: 'storm-air-near', vertexShader: VERT, fragmentShader: FRAG, uniforms: nearUniforms });
  const far = new THREE.Mesh(farGeo, mat);
  const near = new THREE.Mesh(nearGeo, nearMat);
  for (const m of [far, near]) {
    m.frustumCulled = false;
    m.visible = false;
    scene.add(m);
  }
  far.renderOrder = 10;
  near.renderOrder = 13;
  far.name = 'storm-air-slices';
  near.name = 'storm-air-near';

  function build(t) {
    const d = t.airSlices;
    const nearOn = d[0] <= 3.5;
    const list = nearOn ? d.slice(1) : d.slice();
    // Far to near; each slice stands for the slab around it.
    const a = farGeo.getAttribute('aSlice');
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const k = n - 1 - i;
      const D = list[k];
      const prev = k > 0 ? list[k - 1] : nearOn ? d[0] : 0;
      const next = k < n - 1 ? list[k + 1] : D * 1.6;
      a.array[i * 2] = D;
      a.array[i * 2 + 1] = 0.5 * (next - prev);
    }
    a.needsUpdate = true;
    farGeo.instanceCount = n;
    const b = nearGeo.getAttribute('aSlice');
    b.array[0] = d[0];
    b.array[1] = 10;
    b.needsUpdate = true;
    nearGeo.instanceCount = nearOn ? 1 : 0;
    near.userData.on = nearOn;
  }
  build(tier);

  return {
    setTier: build,
    /** @param {{ visible: boolean, beta: number, frontS?: number, frontK?: number }} s */
    update(s) {
      front.set(s.frontS ?? 0, s.frontK ?? 0);
      far.visible = s.visible && s.beta > 1e-5;
      near.visible = far.visible && near.userData.on;
      uniforms.uBetaX.value = s.beta;
      const th = 1 / camera.projectionMatrix.elements[5];
      tanHalf.set(th * camera.aspect, th);
    },
    dispose() {
      scene.remove(far, near);
      farGeo.dispose();
      nearGeo.dispose();
      mat.dispose();
      nearMat.dispose();
    },
  };
}
