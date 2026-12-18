/**
 * Shared pieces of the storm look (spec item 0): uniforms shared by reference across every
 * material (key light, ambient, wind field, flow phases, storm state, ground window), the noise
 * textures, the GLSL kit (`hg`, `dustLit`, `gustAt`, `flowAt`, `groundH`, the far terrain
 * shadow) and a material factory.
 *
 * Dust is lit like the sand it came from: sun times a Henyey-Greenstein lobe times what the
 * terrain lets through, plus sky and ground ambient. Denser dust is more opaque and brighter
 * toward the light, never darker paint.
 * @module world/weatherLook/dustKit
 */
import * as THREE from 'three';
import { fogUniforms } from '../sky.js';
import { SAND_ALBEDO } from '../lightTable.js';
import { bakeFlow, bakeGust, createVolumeBake } from './noiseBake.js';
import { GUST_GLSL, GUST_N, GUST_S, GUST_R, FIELD_W, FIELD_P, advancePhase, gustSpeed, gustAt as gustCpu } from './gustField.js';
import { GROUND_GLSL, GW_N } from './groundWindow.js';

/** Flow-texture periods (m) used by the shaders; every phase wraps at its own period. */
export const PERIOD = Object.freeze({ gust: GUST_S, airA: 384, airB: 128, sheetA: 96, sheetB: 32, rib: 240, plume: 1600, overhead: 1536 });
/** Field origin snap (m): a common multiple of every s and r period, so subtracting it changes nothing. */
const SNAP_S = 1536 * 3;
const SNAP_R = 1536 * 3;

/** Dust albedo: the sand's, desaturated 15% and lifted 5%. */
export const DUST_ALBEDO = (() => {
  const l = 0.2126 * SAND_ALBEDO[0] + 0.7152 * SAND_ALBEDO[1] + 0.0722 * SAND_ALBEDO[2];
  return SAND_ALBEDO.map((c) => (l + (c - l) * 0.85) * 1.05);
})();

/** Uniforms shared by identity across every storm-look material. */
export const DK = {
  uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
  uKeyCol: { value: new THREE.Color() },
  uSkyAmb: { value: new THREE.Color() },
  uGroundAmb: { value: new THREE.Color() },
  uLitSand: { value: new THREE.Color() },
  uDay: { value: 1 },
  uDustAlb: { value: new THREE.Color().fromArray(DUST_ALBEDO) },
  uFieldW: { value: new THREE.Vector2(FIELD_W.x, FIELD_W.z) },
  uFieldOrig: { value: new THREE.Vector2() },
  uWindDir: { value: new THREE.Vector2(FIELD_W.x, FIELD_W.z) },
  uWindStr: { value: 0 },
  uGustTex: { value: /** @type {THREE.Texture|null} */ (null) },
  uFlowTex: { value: /** @type {THREE.Texture|null} */ (null) },
  uVolTex: { value: /** @type {THREE.Texture|null} */ (null) },
  uGustHold: { value: -1 },
  uFlowGust: { value: 0 },
  uFlowAirA: { value: 0 },
  uFlowAirB: { value: 0 },
  uFlowSheetA: { value: 0 },
  uFlowSheetB: { value: 0 },
  uFlowRib: { value: new THREE.Vector2() },
  uFlowOver: { value: 0 },
  uPhPlume: { value: 0 },
  uStorm: { value: 0 },
  uActivity: { value: 0 },
  uDensity: { value: 0 },
  uSunCover: { value: 0 },
  uLookTime: { value: 0 },
  uGwNear: { value: /** @type {THREE.Texture|null} */ (null) },
  uGwFar: { value: /** @type {THREE.Texture|null} */ (null) },
  uGwInfo: { value: new THREE.Vector4() },
  uGwCam: { value: new THREE.Vector2() },
  uBody: { value: new THREE.Vector4(0, -1e5, 0, 0.35) },
};

const FAR_SHADOW_STUB = /* glsl */ `
float sandwakeTsLift = 0.0;
float sandwakeTerrainShadow( vec3 wp ) { return 1.0; }
`;

export const KIT_GLSL = /* glsl */ `
uniform vec3 uKeyDir;
uniform vec3 uKeyCol;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform vec3 uLitSand;
uniform float uDay;
uniform vec3 uDustAlb;
uniform vec2 uFieldW;
uniform vec2 uFieldOrig;
uniform vec2 uWindDir;
uniform float uWindStr;
uniform sampler2D uGustTex;
uniform sampler2D uFlowTex;
uniform highp sampler3D uVolTex;
uniform float uGustHold;
uniform float uFlowGust;
uniform float uFlowAirA;
uniform float uFlowAirB;
uniform float uFlowSheetA;
uniform float uFlowSheetB;
uniform vec2 uFlowRib;
uniform float uFlowOver;
uniform float uPhPlume;
uniform float uStorm;
uniform float uActivity;
uniform float uDensity;
uniform float uSunCover;
uniform float uLookTime;
uniform sampler2D uGwNear;
uniform sampler2D uGwFar;
uniform vec4 uGwInfo;
uniform vec2 uGwCam;
uniform vec4 uBody;
#ifndef PI
#define PI 3.141592653589793
#endif
// Downwind / crosswind metres from a snapped origin near the camera (precision).
vec2 fieldSR( vec2 xz ) {
	return vec2( dot( xz, uFieldW ), dot( xz, vec2( -uFieldW.y, uFieldW.x ) ) ) - uFieldOrig;
}
// Henyey-Greenstein phase function (normalised over the sphere).
float hg( float mu, float g ) {
	float g2 = g * g;
	return ( 1.0 - g2 ) / ( 4.0 * PI * pow( max( 1.0 + g2 - 2.0 * g * mu, 1e-4 ), 1.5 ) );
}
float dkLum( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }
// Never brighter than 1.15 x flat lit sand, rising to 2.2 x looking into a risen sun.
vec3 dustLimit( vec3 col, float mu ) {
	float k = mix( 1.15, 2.2, smoothstep( 0.5, 1.0, mu ) * uDay );
	return col * min( 1.0, k * dkLum( uLitSand ) / max( dkLum( col ), 1e-6 ) );
}
vec3 dustLit( vec3 albedo, vec3 rd, float sunVis, float thick ) {
	float mu = dot( rd, uKeyDir );
	float fwd = hg( mu, 0.70 );
	float ph = mix( 0.28 + 0.9 * fwd, 0.32, thick );
	vec3 amb = mix( uGroundAmb, uSkyAmb, 0.65 );
	return dustLimit( albedo * ( amb + uKeyCol * sunVis * ph ) * 0.3183, mu );
}
vec2 flowAt( vec2 uv ) { return texture( uFlowTex, uv ).rg; }
${GUST_GLSL}
${GROUND_GLSL}
`;

let state = /** @type {null | { farGlsl: string, farUniforms: Record<string, any>, manual: boolean, vol: ReturnType<typeof createVolumeBake>, volTex: THREE.Data3DTexture, gustBytes: Uint8Array, flowTex: THREE.DataTexture, gustTex: THREE.DataTexture, users: number }} */ (null);

/**
 * Create the shared textures once (flow and gust now, the billow volume over the next frames).
 * Safe to call more than once; `release()` once per call.
 * @param {any} ctx
 */
export function initDustKit(ctx) {
  if (state) {
    state.users++;
    return state;
  }
  const flowBytes = bakeFlow(256);
  const flowTex = new THREE.DataTexture(flowBytes, 256, 256, THREE.RGFormat, THREE.UnsignedByteType);
  flowTex.wrapS = flowTex.wrapT = THREE.RepeatWrapping;
  flowTex.magFilter = THREE.LinearFilter;
  flowTex.minFilter = THREE.LinearMipmapLinearFilter;
  flowTex.generateMipmaps = true;
  flowTex.needsUpdate = true;
  const gustBytes = bakeGust(GUST_N);
  const gustTex = new THREE.DataTexture(gustBytes, GUST_N, GUST_N, THREE.RedFormat, THREE.UnsignedByteType);
  gustTex.wrapS = gustTex.wrapT = THREE.RepeatWrapping;
  gustTex.magFilter = gustTex.minFilter = THREE.LinearFilter;
  gustTex.needsUpdate = true;
  const vol = createVolumeBake(64, 0x77b1, () => performance.now());
  const volTex = new THREE.Data3DTexture(vol.data, 64, 64, 64);
  volTex.format = THREE.RGBAFormat;
  volTex.type = THREE.UnsignedByteType;
  volTex.wrapS = volTex.wrapT = volTex.wrapR = THREE.RepeatWrapping;
  volTex.magFilter = volTex.minFilter = THREE.LinearFilter;
  volTex.unpackAlignment = 1;
  volTex.needsUpdate = true;
  DK.uFlowTex.value = flowTex;
  DK.uGustTex.value = gustTex;
  DK.uVolTex.value = volTex;
  const far = ctx?.world?.farShadow;
  const manual = !(ctx?.renderer?.extensions?.has?.('OES_texture_float_linear') ?? true);
  state = {
    farGlsl: far?.glsl || FAR_SHADOW_STUB,
    farUniforms: far?.uniforms || {},
    manual,
    vol,
    volTex,
    gustBytes,
    flowTex,
    gustTex,
    users: 1,
  };
  return state;
}

/** Billow volume ready (baked over the first frames). */
export const volumeReady = () => !!state?.vol.done;

/** Bake a little more of the billow volume (call once per frame). */
export function stepVolumeBake(budgetMs = 3) {
  if (!state || state.vol.done) return;
  if (state.vol.step(budgetMs)) state.volTex.needsUpdate = true;
}

/** CPU gust (0..1) at a world point, from the same bytes and phase as the GPU. */
export function gustAtCpu(x, z) {
  if (DK.uGustHold.value >= 0) return DK.uGustHold.value;
  if (!state) return 0.5;
  return gustCpu(state.gustBytes, x, z, DK.uFlowGust.value);
}

/**
 * Advance every flow phase by one frame (never `time * speed`).
 * @param {number} dt
 * @param {{dir: {x: number, y: number}, strength: number}} wind
 * @param {{x: number, z: number}} cam camera position
 */
export function stepFlows(dt, wind, cam) {
  const w = wind.strength;
  const st = 8 + 20 * w;
  DK.uFlowGust.value = advancePhase(DK.uFlowGust.value, gustSpeed(w), dt, PERIOD.gust);
  DK.uFlowAirA.value = advancePhase(DK.uFlowAirA.value, st, dt, PERIOD.airA);
  DK.uFlowAirB.value = advancePhase(DK.uFlowAirB.value, 1.5 * st, dt, PERIOD.airB);
  const ss = 2.5 + 7 * w;
  DK.uFlowSheetA.value = advancePhase(DK.uFlowSheetA.value, ss, dt, PERIOD.sheetA);
  DK.uFlowSheetB.value = advancePhase(DK.uFlowSheetB.value, 1.6 * ss, dt, PERIOD.sheetB);
  const rib = DK.uFlowRib.value;
  rib.x = advancePhase(rib.x, wind.dir.x * st, dt, PERIOD.rib);
  rib.y = advancePhase(rib.y, wind.dir.y * st, dt, PERIOD.rib);
  DK.uFlowOver.value = advancePhase(DK.uFlowOver.value, 0.6 * st, dt, PERIOD.overhead);
  DK.uPhPlume.value = advancePhase(DK.uPhPlume.value, 1, dt, PERIOD.plume);
  DK.uLookTime.value = advancePhase(DK.uLookTime.value, 1, dt, 4096);
  DK.uWindDir.value.set(wind.dir.x, wind.dir.y);
  DK.uWindStr.value = w;
  const s = cam.x * FIELD_W.x + cam.z * FIELD_W.z;
  const r = cam.x * FIELD_P.x + cam.z * FIELD_P.z;
  DK.uFieldOrig.value.set(Math.floor(s / SNAP_S) * SNAP_S, Math.floor(r / SNAP_R) * SNAP_R);
}

/**
 * Copy this frame's light (after the sky and the storm dimming) into the shared uniforms.
 * @param {any} ctx
 */
export function refreshKitLight(ctx) {
  const sky = ctx.systems?.world?.sky;
  const world = ctx.world;
  DK.uKeyCol.value.copy(world.sunColor);
  if (sky?.sun) DK.uKeyDir.value.subVectors(sky.sun.position, sky.sun.target.position).normalize();
  else if (world.sunDir) DK.uKeyDir.value.copy(world.sunDir);
  if (sky?.hemi) {
    DK.uSkyAmb.value.copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
    DK.uGroundAmb.value.copy(sky.hemi.groundColor).multiplyScalar(sky.hemi.intensity);
  }
  const k = DK.uKeyCol.value;
  const a = DK.uSkyAmb.value;
  const y = Math.max(DK.uKeyDir.value.y, 0);
  DK.uLitSand.value.setRGB(SAND_ALBEDO[0] * (a.r + k.r * y) * 0.3183, SAND_ALBEDO[1] * (a.g + k.g * y) * 0.3183, SAND_ALBEDO[2] * (a.b + k.b * y) * 0.3183);
  DK.uDay.value = world.sunDir ? Math.max(0, Math.min(1, (world.sunDir.y + 0.02) / 0.1)) : 1;
}

/**
 * A transparent storm-look ShaderMaterial: fog uniforms, the shared kit, the far terrain
 * shadow and the caller's own uniforms. Vertex shaders define `mvPosition` and include
 * `<fog_vertex>`; fragments include the tonemapping, colorspace and fog chunks.
 * @param {{ name: string, vertexShader: string, fragmentShader: string, uniforms?: Record<string, {value: any}>,
 *   side?: THREE.Side, defines?: Record<string, any>, fog?: boolean, transparent?: boolean }} o
 */
export function makeLookMaterial(o) {
  const st = state;
  const pre = KIT_GLSL + (st ? st.farGlsl : FAR_SHADOW_STUB);
  const mat = new THREE.ShaderMaterial({
    name: o.name,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...fogUniforms(), ...(st ? st.farUniforms : {}), ...DK, ...(o.uniforms || {}) },
    defines: { ...(st?.manual ? { GW_MANUAL: 1 } : {}), ...(o.defines || {}) },
    vertexShader: pre + o.vertexShader,
    fragmentShader: pre + o.fragmentShader,
    transparent: o.transparent ?? true,
    depthWrite: false,
    fog: o.fog ?? true,
    side: o.side ?? THREE.FrontSide,
  });
  return mat;
}

/** Release one user of the shared textures; the last one disposes them. */
export function releaseDustKit() {
  if (!state) return;
  state.users--;
  if (state.users > 0) return;
  state.flowTex.dispose();
  state.gustTex.dispose();
  state.volTex.dispose();
  state = null;
}

export { GW_N };

/** Hold the gust field at a value 0..1 everywhere (debug), or -1 to release. */
export function setGustHold(v) {
  DK.uGustHold.value = v;
}
