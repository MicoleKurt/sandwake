/**
 * Storm sky shell (spec item 2): a camera-centred sphere drawn right after the sky dome, with
 * alpha = the dust canopy's cover of each view direction. Under it the air is brightest toward
 * the sun (a broad glow and a dull disc that comes and goes with the bands), darker and redder
 * away from it, lighter overhead, and the canopy streams along the wind. Its horizon uses the
 * same colours the fog in-scatter is given, so it meets the fogged terrain without a seam.
 * @module world/weatherLook/stormSky
 */
import * as THREE from 'three';
import { makeLookMaterial } from './dustKit.js';

const VERT = /* glsl */ `
varying vec3 vDir;
#include <fog_pars_vertex>
void main() {
	vDir = position;
	vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
	gl_Position.z = gl_Position.w * 0.99999;
}
`;

const FRAG = /* glsl */ `
uniform vec3 uAway;      // storm air away from the sun
uniform vec3 uSunSide;   // storm air toward the sun
uniform vec3 uGlow;      // forward glow around the sun
uniform vec3 uSunRad;    // clear-sky sun radiance (for the dull disc)
uniform vec3 uSunDirS;
uniform float uTSun;     // sun transmittance through the dust
uniform vec4 uCover;     // canopy: leading edge xe (m), softness s (m), alpha, underside height (m)
uniform float uOverhead; // 0..1 streaming canopy strength
uniform float uGustS;    // gust at the viewer 0..1 (band or lull)
uniform float uInside;   // 0..1 storm envelope share: cover in every direction
varying vec3 vDir;
#include <fog_pars_fragment>
float sat( float v ) { return clamp( v, 0.0, 1.0 ); }
float plane( vec3 rd, float hgt, float ss, float sr ) {
	vec2 xz = cameraPosition.xz + rd.xz / max( rd.y, 0.05 ) * hgt;
	vec2 sr2 = fieldSR( xz );
	return flowAt( vec2( ( sr2.x - uFlowOver ) / ss, sr2.y / sr ) ).g;
}
void main() {
	vec3 rd = normalize( vDir );
	// Canopy cover: the ray meets the slab underside beyond its leading edge.
	float reach = uCover.w * dot( rd.xz, -uFieldW ) / max( rd.y, 0.02 );
	// Nothing sampled on the overhead planes may show near the horizon: there the planes are
	// kilometres away and the samples fan out from the vanishing point.
	float high = smoothstep( 0.25, 0.5, rd.y );
	// Ragged edge: the canopy edge is torn by the streaming dust.
	float rag = ( plane( rd, 300.0, 1536.0, 256.0 ) - 0.5 ) * high;
	float aOut = smoothstep( -uCover.y, uCover.y, reach - uCover.x + rag * 1.4 * uCover.y );
	// Inside the storm the dust is in every direction.
	float a = max( aOut, uInside ) * uCover.z;
	if ( a < 0.002 ) discard;
	float mu = dot( rd, uSunDirS );
	float sunward = pow( sat( mu * 0.5 + 0.5 ), 6.0 );
	vec3 hz = mix( uAway, uSunSide, sunward ) + uGlow * pow( max( mu, 0.0 ), 24.0 );
	// Seen from outside the canopy is a body of dust with a shaded underside, not a flat band.
	hz *= mix( 1.0, mix( 0.82, 1.12, smoothstep( 0.0, 0.45, rd.y ) ), 1.0 - uInside );
	#ifdef USE_FOG
		// Inside, the horizon is exactly the fog in-scatter, so the shell meets the fogged land.
		float fm = dot( rd, swFogSun.xyz );
		vec3 hzF = mix( fogColor, swFogSunColor.rgb, pow( sat( fm * 0.5 + 0.5 ), 6.0 ) ) + swFogGlow.rgb * pow( max( fm, 0.0 ), 24.0 );
		hz = mix( hz, hzF, uInside );
	#endif
	float up = max( rd.y, 0.0 );
	vec3 col = hz * mix( 1.0, 1.22, pow( up, 0.5 ) );
	col *= 1.0 + 0.5 * uTSun * pow( sat( mu * 0.5 + 0.5 ), 4.0 );
	float disc = smoothstep( 0.99975, 0.99993, mu );
	col += uSunRad * uTSun * ( 0.6 * pow( sat( mu ), 24.0 ) * 0.05 + 0.35 * disc );
#if TAPS >= 1
	float o = plane( rd, 120.0, 768.0, 128.0 );
#if TAPS >= 2
	o = 0.6 * o + 0.4 * plane( rd, 400.0, 1536.0, 256.0 );
#endif
	col *= 1.0 + uOverhead * 0.2 * ( o - 0.5 ) * high;
#endif
	// Inside, the far air streams like the near air: the same bands the slices draw, on a curtain
	// 150 m out, brighter toward the sun where they are dense and darker and redder away from it.
	if ( uInside > 0.0 ) {
		float lxz = max( length( rd.xz ), 0.05 );
		vec2 pxz = cameraPosition.xz + rd.xz / lxz * 150.0;
		float hy = 150.0 * rd.y / lxz + 2.0;
		vec2 sr = fieldSR( pxz );
		vec2 uv1 = vec2( ( sr.x - uFlowAirA ) / 384.0, sr.y / 64.0 + hy / 36.0 );
		vec2 uv2 = vec2( ( sr.x - uFlowAirB ) / 128.0, sr.y / 16.0 - hy / 16.0 );
		float n = 0.65 * flowAt( uv1 ).r + 0.35 * flowAt( uv2 ).r;
		float rho = smoothstep( 0.5 - 0.3 * uGustS, 0.66, n ) * ( 1.0 - high );
		float k = mix( mix( 1.05, 0.8, rho ), mix( 0.88, 1.24, rho ), smoothstep( 0.3, 0.9, sunward ) );
		vec3 tint = mix( vec3( 1.0 ), vec3( 1.05, 0.97, 0.88 ), rho * ( 1.0 - sunward ) );
		col = mix( col, col * k * tint, uInside );
	}
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 */
export function createStormSky(ctx, tier) {
  const { scene, camera } = ctx;
  const uniforms = {
    uAway: { value: new THREE.Color() },
    uSunSide: { value: new THREE.Color() },
    uGlow: { value: new THREE.Color() },
    uSunRad: { value: new THREE.Color() },
    uSunDirS: { value: new THREE.Vector3(0, 1, 0) },
    uTSun: { value: 0 },
    uCover: { value: new THREE.Vector4(1e5, 100, 0, 558) },
    uOverhead: { value: 1 },
    uGustS: { value: 0.5 },
    uInside: { value: 0 },
  };
  const geo = new THREE.SphereGeometry(1, 48, 24);
  let mat = /** @type {THREE.ShaderMaterial|null} */ (null);
  const mesh = new THREE.Mesh(geo, undefined);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  mesh.name = 'storm-sky';
  mesh.visible = false;
  scene.add(mesh);
  function build(t) {
    mat?.dispose();
    mat = makeLookMaterial({ name: 'storm-sky', vertexShader: VERT, fragmentShader: FRAG, uniforms, defines: { TAPS: t.skyTaps }, side: THREE.BackSide, fog: true, transparent: false });
    // Opaque list (drawn after the dome at -1000, before the terrain), blended by alpha.
    mat.blending = THREE.CustomBlending;
    mat.blendSrc = THREE.SrcAlphaFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    mat.depthTest = false;
    mat.depthWrite = false;
    mesh.material = mat;
  }
  build(tier);
  return {
    mesh,
    uniforms,
    setTier: build,
    /** @param {{ visible: boolean }} s */
    update(s) {
      mesh.visible = s.visible && uniforms.uCover.value.z > 0.002;
      mesh.position.copy(camera.position);
      mesh.scale.setScalar(camera.far * 0.85);
    },
    dispose() {
      scene.remove(mesh);
      geo.dispose();
      mat?.dispose();
    },
  };
}
