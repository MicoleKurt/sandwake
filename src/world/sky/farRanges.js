/**
 * Far ranges on the horizon (look-terrain T2, all tiers): three camera-centred ring strips
 * (two on Low and Medium) drawn right after the sky dome with no depth test or write, so the
 * terrain covers their feet. Notional distances (40 / 60 / 90 km): no parallax, azimuth fixed
 * in the world. Far layer smooth and tall, middle layer jagged, near layer a line of distant
 * mesas; 20-35% of the compass is empty per layer and the gaps do not line up.
 *
 * Colour: the sky's own horizon colour at that azimuth mixed toward a range tone by
 * 0.10 / 0.18 / 0.28 (far to near), paler toward the foot; the tone is lit by the key and the
 * sky (CPU, per frame, no allocation), +-10% by facing; at night horizon * 0.6; storms fade
 * them into the horizon. One draw call, 1440 triangles per layer.
 * @module world/sky/farRanges
 */
import * as THREE from 'three';
import { createNoise } from '../../core/noise.js';

const SEGMENTS = 720;
const DEG = Math.PI / 180;
const BASE = -4 * DEG;

/**
 * Top elevation (radians) of each layer around the compass. Pure, for tests.
 * @param {number} layer 0 far, 1 middle, 2 near
 * @param {number} az radians
 * @param {ReturnType<typeof createNoise>} n
 */
export function rangeElevation(layer, az, n) {
  const c = Math.cos(az);
  const s = Math.sin(az);
  const g = n.simplex(c * 1.7 + 11.3 * (layer + 1), s * 1.7 - 5.1 * (layer + 1));
  const gap = smooth(-0.35, -0.05, g + 0.12 * n.simplex(c * 6 + layer * 3.3, s * 6));
  let e;
  if (layer === 0) {
    e = 1.9 * (0.25 + 0.75 * n.ridged(c * 2.2 + 4.1, s * 2.2 - 1.7, 2));
  } else if (layer === 1) {
    e = 1.4 * (0.2 + 0.8 * n.ridged(c * 3.5 - 7.3, s * 3.5 + 2.9, 4));
  } else {
    // Mesas: quantised plateau heights with short steep steps.
    const v = 0.5 + 0.5 * n.fbm(c * 5 + 21.7, s * 5 - 9.4, 3);
    const k = v * 5;
    const f = Math.floor(k);
    const st = smooth(0.82, 1.0, k - f);
    e = 0.9 * Math.min(1, ((f + st) / 5) * 1.4 + 0.05 * n.simplex(c * 40, s * 40));
  }
  return e * gap * DEG;
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const VERT = /* glsl */ `
attribute float aLayer;
attribute float aTop;
attribute float aSlope;
uniform vec3 uSunDir;
varying vec3 vDir;
varying float vLayer;
varying float vTop;
varying float vFace;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDir = position;
	vLayer = aLayer;
	vTop = aTop;
	vec3 radial = normalize( vec3( position.x, 0.0, position.z ) );
	vec3 tang = vec3( -radial.z, 0.0, radial.x );
	vec3 n = normalize( -tang * clamp( aSlope * 25.0, -1.0, 1.0 ) - radial * 0.6 + vec3( 0.0, 0.35, 0.0 ) );
	vFace = clamp( dot( n, uSunDir ) * 2.0, -1.0, 1.0 );
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uHorizon;
uniform vec3 uHorizonSun;
uniform vec3 uTone;
uniform float uNight;
uniform float uStorm;
uniform float uLayers;
varying vec3 vDir;
varying float vLayer;
varying float vTop;
varying float vFace;
void main() {
	if ( vLayer > uLayers - 0.5 ) discard;
	vec3 rd = normalize( vDir );
	float mu = dot( rd, uSunDir );
	vec3 hor = mix( uHorizon, uHorizonSun, pow( clamp( mu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 ) );
	float k = vLayer < 0.5 ? 0.10 : vLayer < 1.5 ? 0.18 : 0.28;
	// Paler (more air) toward the foot.
	k *= mix( 0.45, 1.0, smoothstep( 0.0, 1.0, vTop ) );
	vec3 tone = uTone * ( 1.0 + 0.1 * vFace );
	tone = mix( tone, hor * 0.6, uNight );
	vec3 col = mix( hor, tone, k * ( 1.0 + 1.6 * uNight ) );
	col = mix( col, hor, uStorm );
	gl_FragColor = vec4( max( col, vec3( 0.0 ) ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

const TONE_ALBEDO = new THREE.Color(0x8a5a44); // linear after Color() parsing of an sRGB hex

/**
 * @param {{ scene: THREE.Scene, quality: { name: string } }} ctx
 * @param {{ uHorizon: {value: THREE.Vector3}, uHorizonSun: {value: THREE.Vector3}, uSunDir: {value: THREE.Vector3}, uStorm: {value: number} }} skyUniforms
 */
export function createFarRanges(ctx, skyUniforms) {
  const n = createNoise(0x7a11e5);
  const layers = 3;
  const vpl = (SEGMENTS + 1) * 2;
  const pos = new Float32Array(layers * vpl * 3);
  const aLayer = new Float32Array(layers * vpl);
  const aTop = new Float32Array(layers * vpl);
  const aSlope = new Float32Array(layers * vpl);
  const index = [];
  for (let L = 0; L < layers; L++) {
    for (let i = 0; i <= SEGMENTS; i++) {
      const az = (i / SEGMENTS) * Math.PI * 2;
      const e = rangeElevation(L, az, n);
      const eb = rangeElevation(L, az + 0.004, n);
      const slope = (eb - e) / 0.004;
      const c = Math.cos(az);
      const s = Math.sin(az);
      const top = Math.max(e, 0.0005);
      for (let k = 0; k < 2; k++) {
        const el = k === 0 ? BASE : top;
        const v = L * vpl + i * 2 + k;
        pos[v * 3] = c * Math.cos(el);
        pos[v * 3 + 1] = Math.sin(el);
        pos[v * 3 + 2] = s * Math.cos(el);
        aLayer[v] = L;
        aTop[v] = k;
        aSlope[v] = slope;
      }
      if (i < SEGMENTS) {
        const a = L * vpl + i * 2;
        index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLayer', new THREE.BufferAttribute(aLayer, 1));
  geo.setAttribute('aTop', new THREE.BufferAttribute(aTop, 1));
  geo.setAttribute('aSlope', new THREE.BufferAttribute(aSlope, 1));
  geo.setIndex(index);
  const uniforms = {
    uSunDir: skyUniforms.uSunDir,
    uHorizon: skyUniforms.uHorizon,
    uHorizonSun: skyUniforms.uHorizonSun,
    uStorm: skyUniforms.uStorm,
    uTone: { value: new THREE.Vector3(0.3, 0.2, 0.15) },
    uNight: { value: 0 },
    uLayers: { value: 3 },
  };
  const mat = new THREE.ShaderMaterial({
    name: 'sandwake-far-ranges',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'far-ranges';
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  ctx.scene.add(mesh);

  return {
    mesh,
    /**
     * @param {THREE.Camera & {far: number}} camera
     * @param {{ keyCol: number[], keyE: number, skyCol: number[], skyE: number, night: number, keyIsSun: boolean }} L
     * @param {number} sunUp 0..1
     */
    update(camera, L, sunUp) {
      mesh.position.copy(camera.position);
      mesh.scale.setScalar(camera.far * 0.85);
      const kE = L.keyIsSun ? L.keyE * 0.5 * sunUp : 0;
      const t = uniforms.uTone.value;
      t.set(
        (TONE_ALBEDO.r * (L.keyCol[0] * kE + L.skyCol[0] * L.skyE * 0.6)) / Math.PI,
        (TONE_ALBEDO.g * (L.keyCol[1] * kE + L.skyCol[1] * L.skyE * 0.6)) / Math.PI,
        (TONE_ALBEDO.b * (L.keyCol[2] * kE + L.skyCol[2] * L.skyE * 0.6)) / Math.PI,
      );
      uniforms.uNight.value = L.night;
      uniforms.uLayers.value = ctx.quality.name === 'high' || ctx.quality.name === 'ultra' ? 3 : 2;
    },
    dispose() {
      ctx.scene.remove(mesh);
      geo.dispose();
      mat.dispose();
    },
  };
}
