/**
 * Far ranges on the horizon (look-terrain T2, v2-terrain A2, all tiers): camera-centred ring
 * strips drawn right after the sky dome with no depth test or write, so the terrain covers
 * their feet. Azimuth is fixed in the world; no parallax.
 *
 * Layers, back to front (index order is draw order):
 *   0 a very low pale far range (nominal 60 km)              High / Ultra
 *   1 jagged rock range (35 km)                              all tiers
 *   2 a line of distant mesas (22 km)                        all tiers
 *   3 far dune rank (14 km): rounded asymmetric sand lobes   High / Ultra
 *   4 near dune rank (8 km): the streamed dunes carried on   all tiers
 * Low and Medium draw three layers (1, 2, 4), High and Ultra five.
 *
 * Colour (v2-terrain A2): each layer is the sky's horizon colour at that azimuth mixed toward
 * its lit tone by the dust transmission over its nominal distance (the same extinction as the
 * terrain fog), so layers pale with distance by one rule; the foot is 35% nearer the horizon
 * colour than the top; the top edge is antialiased over 1.5 px; each flank is lit by the key
 * from its slope along the azimuth (a lit and a shaded side with a low sun); at dusk and night
 * they are silhouettes darker than the sky. One draw call, 1440 triangles per layer.
 * @module world/sky/farRanges
 */
import * as THREE from 'three';
import { createNoise } from '../../core/noise.js';
import { hash2 } from '../../core/rng.js';
import { airColor } from './atmoLayers.js';

const SEGMENTS = 720;
const DEG = Math.PI / 180;
const BASE = -4 * DEG;
/** Antialiasing apron above each top edge, radians. */
const TOP_APRON = 0.15 * DEG;
/** Nominal distance of each layer, metres (in-scatter). */
export const RANGE_DIST = [60000, 35000, 22000, 14000, 8000];
const LAYERS = 5;

/**
 * Top elevation (radians) of the rock layers around the compass. Pure, for tests.
 * @param {number} layer 0 far, 1 middle, 2 near (mesas)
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

/** Dune-rank lobes: [centre, height, left width, right width] (radians), per rank. */
const LOBES = [[], []];
for (let r = 0; r < 2; r++) {
  let c = 0;
  let i = 0;
  while (c < Math.PI * 2 + 0.2) {
    // 0.15-0.6 degrees, a third of the lobes much lower (breaks in the rank).
    const low = hash2(i, r, 0x5d22) < 0.33 ? 0.35 : 1;
    const h = (0.15 + 0.45 * hash2(i, r, 0x5d1e) ** 1.4) * low * (r === 0 ? 1 : 0.8) * DEG;
    const wl = (1.2 + 2.6 * hash2(i, r, 0x5d1f)) * DEG * (r === 0 ? 1 : 0.8);
    const wr = wl * (1.15 + 0.9 * hash2(i, r, 0x5d20));
    LOBES[r].push([c, h, wl, wr]);
    c += (1.4 + 3.2 * hash2(i, r, 0x5d21)) * DEG;
    i++;
  }
}

/**
 * Top elevation (radians) of a dune rank: overlapping rounded, asymmetric sand lobes
 * pow(1 - ((az - c) / w)^2, 0.7), 0.3-0.9 degrees high. Pure, for tests.
 * @param {number} rank 0 near, 1 far
 * @param {number} az radians, 0..2 pi
 */
export function duneRankElevation(rank, az) {
  let e = 0;
  for (const [c, h, wl, wr] of LOBES[rank]) {
    for (const off of [0, Math.PI * 2, -Math.PI * 2]) {
      const d = az - (c + off);
      const w = d < 0 ? wl : wr;
      if (Math.abs(d) >= w) continue;
      const q = d / w;
      e = Math.max(e, h * Math.pow(1 - q * q, 0.7));
    }
  }
  return e;
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const VERT = /* glsl */ `
attribute float aLayer;
attribute float aElTop;
attribute float aSlope;
uniform vec3 uSunDir;
varying vec3 vDir;
varying float vLayer;
varying float vElTop;
varying float vFace;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDir = position;
	vLayer = aLayer;
	vElTop = aElTop;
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
uniform vec3 uToneSand;
uniform float uNight;
uniform float uStorm;
uniform float uBeta;
uniform float uLowSun;
uniform float uSandK;
uniform vec3 uAir;
uniform vec4 uEnd;
varying vec3 vDir;
varying float vLayer;
varying float vElTop;
varying float vFace;
void main() {
	vec3 rd = normalize( vDir );
	float el = asin( clamp( rd.y, -1.0, 1.0 ) );
	// Top edge antialiased over 1.5 px (the geometry carries a small apron above it).
	float fw = max( fwidth( el ), 1e-6 );
	// Dune ranks: a softer top edge (3 px), they are hazy sand, not cut card.
	float alpha = clamp( ( vElTop - el ) / ( ( vLayer > 2.5 ? 3.0 : 1.5 ) * fw ) + 0.5, 0.0, 1.0 );
	if ( alpha <= 0.0 ) discard;
	float mu = dot( rd, uSunDir );
	vec3 hor = mix( uHorizon, uHorizonSun, pow( clamp( mu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 ) );
	// Dust transmission over the layer's nominal distance (same extinction as the fog).
	float dist = vLayer < 0.5 ? ${RANGE_DIST[0].toFixed(1)} : vLayer < 1.5 ? ${RANGE_DIST[1].toFixed(1)} : vLayer < 2.5 ? ${RANGE_DIST[2].toFixed(1)} : vLayer < 3.5 ? ${RANGE_DIST[3].toFixed(1)} : ${RANGE_DIST[4].toFixed(1)};
	// Review 1: the dune ranks carry more of their sand tone (0.75, rock 0.4): at 0.4 the near
	// rank read as a pale strip of horizon between the land's end and the rock ranges.
	float k = ( vLayer > 2.5 ? uSandK : 0.4 ) * exp( - 0.35 * uBeta * dist );
	// Paler (more air) toward the foot: the foot is 35% nearer the horizon colour.
	k *= mix( 0.65, 1.0, smoothstep( 0.0, 1.0, el / max( vElTop, 1e-4 ) ) );
	bool sand = vLayer > 2.5;
	// Review 2: the near rank (the only dune rank on Low / Medium) has inner silhouettes: a
	// second, lower line of lobes at two scales, with the band above it paler (one rank
	// farther, more air), so it reads as overlapping dunes, not one even haze strip. ALU only.
	if ( vLayer > 3.5 ) {
		float az = atan( rd.z, rd.x );
		float inner = vElTop * ( 0.52 + 0.2 * sin( az * 53.0 + 1.3 ) + 0.12 * sin( az * 131.0 + 4.1 ) );
		k *= mix( 1.0, mix( 0.78, 0.62, uLowSun ), smoothstep( inner - 2.0 * fw, inner + 2.0 * fw, el ) );
	}
	vec3 tone = ( sand ? uToneSand : uTone ) * ( 1.0 + ( sand ? 0.1 + 0.25 * uLowSun : 0.1 + 0.15 * uLowSun ) * vFace );
	tone = mix( tone, hor * 0.6, uNight );
	// v2-light: the air in front of the rock ranges is blue, not the pale horizon, so they step
	// back into the distance (less at their foot, where the dust lies).
	float sunSide = clamp( mu * 0.5 + 0.5, 0.0, 1.0 );
	vec3 air = sand ? hor : mix( hor, uAir, 0.5 * ( 1.0 - 0.75 * uLowSun * sunSide * sunSide * sunSide ) * smoothstep( 0.0, 0.7, el / max( vElTop, 1e-4 ) ) * ( 1.0 - uNight ) );
	vec3 col = mix( air, tone, min( k * ( 1.0 + 1.6 * uNight ), 0.9 ) );
	// Below the horizon every skirt is the colour the terrain ends in (same as the dome there):
	// a tile that has not arrived yet reads as hazy ground, not as a hole with streaks.
	vec3 foot = mix( hor, mix( uEnd.rgb, hor * 0.6, uNight ), uEnd.w ) * ( 1.0 - 0.15 * clamp( - el / 0.17, 0.0, 1.0 ) );
	col = mix( foot, col, smoothstep( -0.006, 0.0, el ) );
	col = mix( col, hor, uStorm );
	gl_FragColor = vec4( max( col, vec3( 0.0 ) ), alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

const TONE_ALBEDO = new THREE.Color(0x8a5a44); // linear after Color() parsing of an sRGB hex
const SAND_ALBEDO = new THREE.Color(0xc2a075);

/**
 * @param {{ scene: THREE.Scene, quality: { name: string } }} ctx
 * @param {{ uHorizon: {value: THREE.Vector3}, uHorizonSun: {value: THREE.Vector3}, uSunDir: {value: THREE.Vector3}, uStorm: {value: number} }} skyUniforms
 */
export function createFarRanges(ctx, skyUniforms) {
  const n = createNoise(0x7a11e5);
  const vpl = (SEGMENTS + 1) * 2;
  const pos = new Float32Array(LAYERS * vpl * 3);
  const aLayer = new Float32Array(LAYERS * vpl);
  const aElTop = new Float32Array(LAYERS * vpl);
  const aSlope = new Float32Array(LAYERS * vpl);
  const index = [];
  const indexLow = [];
  const elev = (L, az) => (L === 0 ? 0.45 * rangeElevation(0, az, n) : L <= 2 ? rangeElevation(L, az, n) : duneRankElevation(L === 4 ? 0 : 1, ((az % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)));
  for (let L = 0; L < LAYERS; L++) {
    for (let i = 0; i <= SEGMENTS; i++) {
      const az = (i / SEGMENTS) * Math.PI * 2;
      const e = elev(L, az);
      const eb = elev(L, az + 0.004);
      const slope = (eb - e) / 0.004;
      const c = Math.cos(az);
      const s = Math.sin(az);
      const top = Math.max(e, 0.0005);
      for (let k = 0; k < 2; k++) {
        const el = k === 0 ? BASE : top + TOP_APRON;
        const v = L * vpl + i * 2 + k;
        pos[v * 3] = c * Math.cos(el);
        pos[v * 3 + 1] = Math.sin(el);
        pos[v * 3 + 2] = s * Math.cos(el);
        aLayer[v] = L;
        aElTop[v] = e;
        aSlope[v] = slope;
      }
      if (i < SEGMENTS) {
        const a = L * vpl + i * 2;
        index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        // Review 1: Low / Medium submit only layers 1, 2 and 4 (they were rasterised, then
        // discarded per pixel).
        if (L === 1 || L === 2 || L === 4) indexLow.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLayer', new THREE.BufferAttribute(aLayer, 1));
  geo.setAttribute('aElTop', new THREE.BufferAttribute(aElTop, 1));
  geo.setAttribute('aSlope', new THREE.BufferAttribute(aSlope, 1));
  geo.setIndex(index);
  // Same attributes, the three-layer index.
  const geoLow = new THREE.BufferGeometry();
  for (const k of ['position', 'aLayer', 'aElTop', 'aSlope']) geoLow.setAttribute(k, geo.getAttribute(k));
  geoLow.setIndex(indexLow);
  geoLow.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
  const end = { x: 0.4, y: 0.3, z: 0.2, w: 0 };
  const uniforms = {
    uSunDir: skyUniforms.uSunDir,
    uHorizon: skyUniforms.uHorizon,
    uHorizonSun: skyUniforms.uHorizonSun,
    uStorm: skyUniforms.uStorm,
    uTone: { value: new THREE.Vector3(0.3, 0.2, 0.15) },
    uToneSand: { value: new THREE.Vector3(0.4, 0.3, 0.2) },
    uNight: { value: 0 },
    uBeta: { value: 1e-4 },
    uLowSun: { value: 0 },
    uSandK: { value: 0.75 },
    uAir: { value: new THREE.Vector3() },
    uEnd: { value: end },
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
    // Stays in the opaque list (drawn first, renderOrder -999) but blends its antialiased top
    // edge over the dome (three switches NormalBlending off on opaque materials).
    transparent: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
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
     * @param {{ keyCol: number[], keyE: number, skyCol: number[], skyE: number, night: number, keyIsSun: boolean, betaDust: number }} L
     * @param {number} sunUp 0..1
     * @param {number} [elevDeg] sun elevation, degrees
     */
    update(camera, L, sunUp, elevDeg = 45) {
      mesh.position.copy(camera.position);
      mesh.scale.setScalar(camera.far * 0.85);
      const kE = L.keyIsSun ? L.keyE * 0.5 * sunUp : 0;
      const t = uniforms.uTone.value;
      const e0 = L.keyCol[0] * kE + L.skyCol[0] * L.skyE * 0.6;
      const e1 = L.keyCol[1] * kE + L.skyCol[1] * L.skyE * 0.6;
      const e2 = L.keyCol[2] * kE + L.skyCol[2] * L.skyE * 0.6;
      t.set((TONE_ALBEDO.r * e0) / Math.PI, (TONE_ALBEDO.g * e1) / Math.PI, (TONE_ALBEDO.b * e2) / Math.PI);
      uniforms.uToneSand.value.set((SAND_ALBEDO.r * e0) / Math.PI, (SAND_ALBEDO.g * e1) / Math.PI, (SAND_ALBEDO.b * e2) / Math.PI);
      uniforms.uNight.value = L.night;
      const low = Math.max(0, Math.min(1, (35 - elevDeg) / 25)) * sunUp;
      uniforms.uLowSun.value = low;
      // v3: by day the dune ranks take their colour from the air they stand in and hardly any from
      // the pale horizon, or they are a flat strip of fog under the blue ranges.
      const day = Math.max(0, Math.min(1, (elevDeg - 10) / 20));
      const sandK = 0.75 + 0.4 * day;
      uniforms.uSandK.value = sandK;
      const air = airColor(L.zenith, L.mid, L.horizon, uniforms.uAir.value);
      // v2-light: the dune ranks lie behind the same blue air as the streamed land in front of
      // them (8 km of it), or they read as a beige strip between hazy land and blue ranges.
      uniforms.uToneSand.value.lerp(air, (1.35 - 0.9 * low) * (1 - Math.exp(-L.betaAir * RANGE_DIST[4] * 2)) * (1 - L.night));
      uniforms.uBeta.value = L.betaDust;
      const all = ctx.quality.name === 'high' || ctx.quality.name === 'ultra';
      const g = all ? geo : geoLow;
      if (mesh.geometry !== g) mesh.geometry = g;
      // A1: the near rank's foot colour, for the terrain's end (sky.js swFogEnd). Same terms as
      // the fragment shader at a face-on foot (vFace 0, el below the horizon).
      const k4 = 0.65 * sandK * Math.exp(-0.35 * L.betaDust * RANGE_DIST[4]);
      const ts = uniforms.uToneSand.value;
      end.x = ts.x;
      end.y = ts.y;
      end.z = ts.z;
      end.w = Math.min(k4 * (1 + 1.6 * L.night), 0.9) * (1 - uniforms.uStorm.value);
    },
    /** Near-rank foot colour (rgb, linear radiance) and its weight over the horizon colour (w). */
    end,
    dispose() {
      ctx.scene.remove(mesh);
      geo.dispose();
      geoLow.dispose();
      mat.dispose();
    },
  };
}
