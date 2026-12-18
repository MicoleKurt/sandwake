/**
 * Sky, day cycle, sun / ring-light / sky-bounce lights, cascaded sun shadows and the global
 * height fog with aerial perspective (realism bible sections 1 and 3).
 *
 * - `installAtmosphere()` patches three.js fog chunks once at boot so EVERY material with
 *   `fog: true` gets the same two-layer analytic atmosphere: a ground-hugging dust layer and
 *   thin wavelength-dependent air, integrated exactly along the view ray. Haze builds with
 *   distance (ridges at 1 km keep ~85% contrast at noon, far ranges turn pale and blue) and
 *   with depth below the camera, never as a blanket over the whole frame. In-scatter is the
 *   horizon colour (so the last ridge dissolves into the sky without a seam), warmer towards
 *   the sun, plus a forward-scatter glow around a low sun. It also installs the cascaded
 *   shadow chunks (world/shadows.js). Custom ShaderMaterials get the fog by merging
 *   `UniformsLib.fog` and `fogUniforms()` and including the four fog chunks.
 * - The sky dome uses the same horizon colours: deep blue zenith, pale horizon band, sun
 *   disc (0.53 deg, HDR) with a tight aureole, antisolar pink belt at dawn/dusk, stars, and the
 *   ringed planet drawn behind the atmosphere (it is never darker than the sky around it).
 * - Lights follow Table 1A in physical units: DirectionalLight `sun` (key; the planet's
 *   ring-light at night) and HemisphereLight `hemi` (sky irradiance from above, warm sand
 *   bounce from below). Exposure is a fixed table, written to `renderer.toneMappingExposure`
 *   and applied once in the tone-map pass (fx/post.js).
 * - A 24-minute day (`ctx.world.time.t`, 0.25 = sunrise, 0.5 = noon, max elevation 68 deg).
 * @module world/sky
 */
import * as THREE from 'three';
import { createLightState, evaluateLight, sunDirection, KEY_SWAP_ELEV } from './lightTable.js';
import { createCascadedShadows, installCascadeChunks } from './shadows.js';
import { SKY_LAYERS_GLSL, createSkyLayers } from './sky/skyLayers.js';
import { createFarRanges } from './sky/farRanges.js';
import { hazeBeta, airColor, HAZE_H } from './sky/atmoLayers.js';

/** Real seconds per in-game day. */
export const DAY_SECONDS = 24 * 60;
/** Day fraction at boot: just after sunrise. */
export const START_TIME = 0.27;

/** Direction to the ringed planet (fixed in the sky, NNW, about 12 deg up). Its ring-light is the night key. */
export const PLANET_DIR = new THREE.Vector3(-0.3, 0.21, -0.93).normalize();
/** Night key direction: the planet's azimuth, 24 deg up (ring-light scattered high in the sky). */
export const RING_LIGHT_DIR = new THREE.Vector3(PLANET_DIR.x, 0, PLANET_DIR.z).normalize().multiplyScalar(Math.cos((24 * Math.PI) / 180)).setY(Math.sin((24 * Math.PI) / 180));

/** Thin air: extinction at sea level (green), scale height. Wavelength ratios are in the shader. */
const BETA_AIR = 2.5e-5;
const H_AIR = 2500;

// Shared fog uniform values. Plain objects (not Vector4) so three.js shares them by
// reference across every material's cloned uniforms.
const fogParams = { x: 1.2e-4, y: 1 / 300, z: 0, w: 0 }; // dust beta, 1/H dust, fog base height, unused
const fogAir = { x: BETA_AIR, y: 1 / H_AIR, z: 0, w: 0 }; // air beta (green), 1/H air, terrain view distance, unused
const fogSun = { x: 0, y: 1, z: 0, w: 1 }; // sun direction, unused
const fogSunColor = { x: 1, y: 0.8, z: 0.6, w: 0 }; // horizon colour on the sun side
const fogGlow = { x: 0, y: 0, z: 0, w: 0 }; // forward-scatter glow colour around the sun
const fogAirCol = { x: 0.3, y: 0.4, z: 0.6, w: 0 }; // look-terrain T4: air in-scatter colour (bluer than the dust's)

/**
 * Uniforms to merge into a custom fogged ShaderMaterial (together with UniformsLib.fog).
 * @returns {Record<string, {value: any}>}
 */
export function fogUniforms() {
  return {
    swFogParams: { value: fogParams },
    swFogAir: { value: fogAir },
    swFogSun: { value: fogSun },
    swFogSunColor: { value: fogSunColor },
    swFogGlow: { value: fogGlow },
    swFogAirCol: { value: fogAirCol },
  };
}

const FOG_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vSwFogRay;
#endif
`;

const FOG_VERTEX = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vSwFogRay = mvPosition.xyz * mat3( viewMatrix );
#endif
`;

const FOG_PARS_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vSwFogRay;
	uniform vec4 swFogParams;
	uniform vec4 swFogAir;
	uniform vec4 swFogSun;
	uniform vec4 swFogSunColor;
	uniform vec4 swFogGlow;
	uniform vec4 swFogAirCol;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	// Optical depth of an exponential layer (density beta * exp(-(y - base) / H)) along a ray.
	float swLayerDepth( float beta, float invH, float camH, float dy, float dist ) {
		float k = clamp( dy * invH, -40.0, 40.0 );
		float f = abs( k ) > 1e-3 ? ( 1.0 - exp( - k ) ) / k : 1.0 - 0.5 * k;
		return beta * dist * min( exp( - camH * invH ), 4.0 ) * f;
	}
#endif
`;

const FOG_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	if ( swFogParams.x > 0.0 ) {
		float swFd = length( vSwFogRay );
		vec3 swRd = vSwFogRay / max( swFd, 1e-3 );
		float swCamH = cameraPosition.y - swFogParams.z;
		float swTauD = swLayerDepth( swFogParams.x, swFogParams.y, swCamH, vSwFogRay.y, swFd );
		// look-terrain T4: a 45 m ground haze layer (Medium+; w = 0 skips it) on top of the dust.
		// Its base is the low ground around the camera: a camera below it (deep in a corridor)
		// sees at most the base density, never the dust layer's 4x cap.
		if ( swFogParams.w > 0.0 ) swTauD += swLayerDepth( swFogParams.w, swFogAir.w, max( swCamH, 0.0 ), vSwFogRay.y, swFd );
		float swTauA = swLayerDepth( swFogAir.x, swFogAir.y, swCamH, vSwFogRay.y, swFd );
		vec3 swTd = exp( - swTauD * vec3( 1.0, 1.04, 1.10 ) );
		vec3 swTa = exp( - swTauA * vec3( 0.45, 1.0, 2.2 ) );
		float swMu = dot( swRd, swFogSun.xyz );
		vec3 swIn = mix( fogColor, swFogSunColor.rgb, pow( clamp( swMu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 ) );
		swIn += swFogGlow.rgb * pow( max( swMu, 0.0 ), 24.0 );
		// Two in-scatter colours: the dust's (horizon, sun side, glow) and the air's (bluer), so
		// far shadows turn blue while far lit sand keeps its warmth.
		vec3 swRgb = gl_FragColor.rgb * swTd * swTa + swIn * ( 1.0 - swTd ) + swFogAirCol.rgb * ( 1.0 - swTa ) * swTd;
		// The streamed terrain ends at the view distance: be fully hazed just before it.
		if ( swFogAir.z > 0.0 ) swRgb = mix( swRgb, swIn, smoothstep( 0.8, 0.98, swFd / swFogAir.z ) );
		gl_FragColor.rgb = swRgb;
	} else {
		#ifdef FOG_EXP2
			float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		#else
			float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		#endif
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	}
#endif
`;

let atmosphereInstalled = false;

/**
 * Patch three.js fog and shadow chunks and built-in material uniforms. Call once before the
 * first render (main.js does). Idempotent.
 */
export function installAtmosphere() {
  if (atmosphereInstalled) return;
  atmosphereInstalled = true;
  THREE.ShaderChunk.fog_pars_vertex = FOG_PARS_VERTEX;
  THREE.ShaderChunk.fog_vertex = FOG_VERTEX;
  THREE.ShaderChunk.fog_pars_fragment = FOG_PARS_FRAGMENT;
  THREE.ShaderChunk.fog_fragment = FOG_FRAGMENT;
  const extra = fogUniforms();
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && lib.uniforms.fogColor) Object.assign(lib.uniforms, extra);
  }
  installCascadeChunks();
}

// ---------------------------------------------------------------------------------------
// Sky dome shader

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDir = wp.xyz - cameraPosition;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SKY_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSunDir;
uniform vec3 uSunRad;      // sun colour * irradiance (0 when below the horizon)
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uHorizonSun;
uniform vec3 uBeltCol;
uniform float uBelt;
uniform float uNight;
uniform float uTime;
uniform float uStorm;
uniform float uAirTau;
uniform float uMie;
uniform vec3 uPlanet;
uniform vec3 uPlanetX;
uniform vec3 uPlanetY;
uniform vec3 uSpaceSun;   // direction of the sun as seen from the planet (= world sun direction)
varying vec3 vDir;
${SKY_LAYERS_GLSL}

vec3 skyHash33( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.xxy + p.yxx ) * p.zyx );
}

void main() {
	vec3 rd = normalize( vDir );
	float y = rd.y;
	float mu = dot( rd, uSunDir );

	// Horizon band, warmer towards the sun; it is also the fog in-scatter colour.
	float sunSide = pow( clamp( mu * 0.5 + 0.5, 0.0, 1.0 ), 6.0 );
	vec3 hor = mix( uHorizon, uHorizonSun, sunSide );
	// Horizon band ~10 deg (bible 5.5), thicker under the sun where the dust glows.
	float up = 1.0 - exp( - max( y, 0.0 ) * mix( 5.5, 4.0, sunSide ) );
	vec3 sky = mix( hor, uZenith, up );
	// Antisolar pink belt over the blue-grey earth shadow at dawn and dusk.
	float belt = uBelt * clamp( - mu, 0.0, 1.0 ) * smoothstep( 0.02, 0.07, y ) * ( 1.0 - smoothstep( 0.09, 0.17, y ) );
	sky = mix( sky, uBeltCol, belt * 0.55 );
	// look-terrain T2: pale dust band low on the horizon.
	sky = skyDustBand( sky, rd, hor );

	// Broad forward (Mie) scatter in the dust around the sun. It REPLACES the sky colour
	// instead of being added to it: blue zenith + near-white glow reads lavender, while the
	// dust around a low sun is amber. Colour: the sun-side horizon tinted by the key hue.
	float mup = clamp( mu, 0.0, 1.0 );
	{
		float sunLum = dot( uSunRad, vec3( 0.2126, 0.7152, 0.0722 ) );
		vec3 keyHue = uSunRad / max( max( uSunRad.r, max( uSunRad.g, uSunRad.b ) ), 1e-5 );
		vec3 mieCol = uHorizonSun * 1.12 * mix( vec3( 1.0 ), keyHue, 0.5 );
		mieCol = mix( mieCol, vec3( dot( mieCol, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.1 );
		float m = clamp( uMie * 0.45 * pow( mup, 6.0 ), 0.0, 0.9 ) * smoothstep( 0.0, 0.05, sunLum );
		sky = mix( sky, mieCol, m );
	}

	// look-terrain T2: thin high cloud (Medium+), in front of the stars and the planet.
	vec4 cloud = skyClouds( rd, hor, uSunDir, uSunRad, uZenith, mup, uStorm );

	// Celestial bodies sit behind the atmosphere: added, dimmed by the air mass.
	float airMass = 1.0 / ( max( y, 0.0 ) + 0.15 * pow( max( y + 0.02, 0.0 ) + 0.06, 0.6 ) + 0.01 );
	float trans = exp( - uAirTau * airMass ) * ( 1.0 - uStorm );
	vec3 body = vec3( 0.0 );
	float occl = 0.0;

	// Ringed planet: banded sphere lit by the sun, tilted ring with gaps.
	float pz = dot( rd, uPlanet );
	if ( pz > 0.9 ) {
		vec2 q = vec2( dot( rd, uPlanetX ), dot( rd, uPlanetY ) ) / pz;
		const float RQ = 0.072;
		float pr = length( q ) / RQ;
		const float CT = 0.9563;
		const float ST = 0.2924;
		vec2 rq = vec2( q.x * CT + q.y * ST, -q.x * ST + q.y * CT );
		float rr = length( vec2( rq.x, rq.y / 0.26 ) ) / RQ;
		vec3 L = normalize( uSpaceSun );
		if ( pr < 1.0 ) {
			vec3 n = normalize( q.x / RQ * uPlanetX + q.y / RQ * uPlanetY - sqrt( max( 1.0 - pr * pr, 0.0 ) ) * uPlanet );
			float ndl = dot( n, L );
			float lit = smoothstep( -0.06, 0.25, ndl ) * ( 0.55 + 0.45 * max( ndl, 0.0 ) );
			float lat = ( q.y * CT - q.x * ST ) / RQ;
			float bands = 0.5 + 0.5 * sin( lat * 17.0 + sin( lat * 6.0 + q.x * 9.0 ) * 1.4 );
			float fine = 0.5 + 0.5 * sin( lat * 61.0 + bands * 3.0 );
			vec3 alb = mix( vec3( 0.70, 0.60, 0.46 ), vec3( 0.46, 0.50, 0.56 ), bands * 0.75 ) * ( 0.9 + 0.1 * fine );
			vec3 pc = alb * lit * 0.42;
			pc *= 1.0 - 0.3 * pow( pr, 4.0 );
			// faint glow of the ring on the night side
			pc += alb * 0.012;
			float edge = 1.0 - smoothstep( 0.97, 1.0, pr );
			body += pc * edge;
			occl = edge;
		}
		float ring = smoothstep( 1.45, 1.5, rr ) * ( 1.0 - smoothstep( 2.25, 2.33, rr ) );
		ring *= 0.55 + 0.45 * sin( rr * 46.0 ) * sin( rr * 13.0 + 1.0 );
		ring *= 1.0 - 0.85 * smoothstep( 1.86, 1.88, rr ) * ( 1.0 - smoothstep( 1.93, 1.95, rr ) );
		bool front = rq.y < 0.0;
		if ( ring > 0.0 && ( front || pr > 1.0 ) ) {
			float ringLit = 0.35 + 0.65 * smoothstep( -0.4, 0.4, dot( L, uPlanetY ) + 0.25 );
			vec3 rc = vec3( 0.80, 0.72, 0.62 ) * 0.36 * ringLit;
			float a = clamp( ring, 0.0, 1.0 ) * 0.7;
			body = mix( body, rc, a );
			occl = max( occl, a );
		}
	}

	// Stars, hidden by the planet, fading out near the horizon and in daylight.
	vec3 sp = rd * 170.0;
	vec3 cell = floor( sp );
	vec3 h = skyHash33( cell );
	float sd = length( sp - ( cell + 0.25 + 0.5 * h ) );
	float twinkle = 0.75 + 0.25 * sin( uTime * ( 1.5 + 3.0 * h.z ) + h.y * 40.0 );
	float star = ( 1.0 - smoothstep( 0.0, 0.16, sd ) ) * step( 0.955, h.x ) * ( 0.3 + 2.0 * h.y * h.y ) * twinkle;
	body += vec3( 0.85, 0.92, 1.1 ) * star * 0.6 * uNight * smoothstep( 0.05, 0.25, y ) * ( 1.0 - occl );

	sky += body * trans * ( 1.0 - cloud.w );
	sky = mix( sky, cloud.rgb, cloud.w );

	// Sun: 0.53 deg disc (HDR) plus aureole; storms swallow it.
	float disc = smoothstep( 0.999986, 0.999991, mu ) * smoothstep( -0.012, 0.0, y );
	sky += uSunRad * ( 40.0 * disc * ( 1.0 - uStorm ) * ( 1.0 - 0.6 * cloud.w ) + ( 0.9 * pow( mup, 5000.0 ) + 0.07 * pow( mup, 300.0 ) ) * ( 1.0 - 0.7 * uStorm ) );

	// Below the horizon: the fog colour the terrain fades into (plus the same glow).
	vec3 below = hor + uSunRad * 0.10 * pow( mup, 24.0 ) * 0.5;
	vec3 col = mix( below, sky, smoothstep( -0.02, 0.0, y ) );
	col = mix( col, hor, uStorm * 0.85 );
	gl_FragColor = vec4( max( col, vec3( 0.0 ) ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------------------

const DEG = 180 / Math.PI;

/**
 * Sky, lights and atmosphere system. Owns `ctx.world.time`, `sunDir`, `sunColor`,
 * `fogColor` updates and `ctx.world.atmo` (shared lighting uniforms, see notes).
 * @param {import('../main.js').Ctx} ctx
 */
export function createSkySystem(ctx) {
  const { scene, camera, renderer, world, quality } = ctx;

  const planetX = new THREE.Vector3().crossVectors(PLANET_DIR, new THREE.Vector3(0, 1, 0)).normalize();
  const planetY = new THREE.Vector3().crossVectors(planetX, PLANET_DIR).normalize();

  const uniforms = {
    uSunDir: { value: new THREE.Vector3(1, 0.1, 0) },
    uSunRad: { value: new THREE.Vector3() },
    uZenith: { value: new THREE.Vector3() },
    uHorizon: { value: new THREE.Vector3() },
    uHorizonSun: { value: new THREE.Vector3() },
    uBeltCol: { value: new THREE.Vector3() },
    uBelt: { value: 0 },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uStorm: { value: 0 },
    uAirTau: { value: 0.05 },
    uMie: { value: 1 },
    uPlanet: { value: PLANET_DIR.clone() },
    uPlanetX: { value: planetX },
    uPlanetY: { value: planetY },
    uSpaceSun: { value: new THREE.Vector3(1, 0, 0) },
  };
  const layers = createSkyLayers(ctx);
  Object.assign(uniforms, layers.uniforms);
  const domeMat = new THREE.ShaderMaterial({
    name: 'sandwake-sky',
    defines: { SKY_CLOUD: layers.tier() },
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.name = 'sky-dome';
  scene.add(dome);
  const ranges = createFarRanges(ctx, uniforms);

  // The sun is added before any other light so it and its cascade helpers are the first
  // shadow-casting directional lights (world/shadows.js relies on it).
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.name = 'sun';
  sun.castShadow = true;
  scene.add(sun);
  scene.add(sun.target);

  const cascades = createCascadedShadows(ctx, sun);

  const hemi = new THREE.HemisphereLight(0x8899bb, 0x886644, 1);
  hemi.name = 'sky-ambient';
  scene.add(hemi);

  scene.fog = new THREE.FogExp2(0xccbbaa, 0.0004);

  const onQuality = () => {
    // Keep the old meaning of shadowRange (half size of the area with sun shadows).
    cascades.configure();
    const ct = layers.tier();
    if (domeMat.defines.SKY_CLOUD !== ct) {
      domeMat.defines.SKY_CLOUD = ct;
      domeMat.needsUpdate = true;
    }
  };
  onQuality();
  const offQuality = ctx.events.on('quality:change', onQuality);
  const offTeleport = ctx.events.on('player:teleport', () => {
    cascades.invalidate();
    fogBaseSnap = true;
  });

  const L = createLightState();

  // Shared lighting state for custom shaders (bible 0.8). Uniform objects are shared by
  // identity: merge them into a ShaderMaterial's uniforms and read them every frame.
  const atmo = {
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, // true sun direction (may be below the horizon)
      uKeyDir: { value: new THREE.Vector3(0, 1, 0) }, // direction of the key light actually used (sun or ring-light)
      uSunCol: { value: new THREE.Color(1, 1, 1) }, // key hue (linear, max channel ~1)
      uSunE: { value: 3 }, // key irradiance
      uSkyCol: { value: new THREE.Color(1, 1, 1) },
      uSkyE: { value: 0.75 },
      uBounceCol: { value: new THREE.Color(0.5, 0.4, 0.3) }, // ground bounce irradiance
      uFogHorizon: { value: new THREE.Color() },
      uFogSunSide: { value: new THREE.Color() },
      uBetaDust: { value: 1.2e-4 },
      uHDust: { value: 300 },
      uBetaAir: { value: BETA_AIR },
      uHAir: { value: H_AIR },
      uFogBase: { value: 0 },
      uExposure: { value: 1.2 },
      uShadowStrength: { value: 1 },
      uNight: { value: 0 },
      uStorm: { value: 0 },
    },
  };
  world.atmo = atmo;
  const A = atmo.uniforms;

  // Scratch objects: no per-frame allocation.
  const sd = { x: 0, y: 1, z: 0 };
  const lightDir = new THREE.Vector3();
  let shadowFromSun = null;
  const camDir = new THREE.Vector3();
  let fogBase = 0;
  let fogBaseSnap = true;
  let fogSampleTimer = 0;
  let fogTarget = 0;

  /** Low-frequency ground level around the camera (dunes mostly removed). */
  function sampleFogBase() {
    const cx = camera.position.x;
    const cz = camera.position.z;
    let mn = Infinity;
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const h = world.heightAt(cx + Math.cos(a) * 260, cz + Math.sin(a) * 260);
      mn = Math.min(mn, h);
      sum += h;
    }
    const c = world.heightAt(cx, cz);
    mn = Math.min(mn, c);
    return mn * 0.7 + ((sum + c) / 9) * 0.3;
  }

  return {
    sun,
    hemi,
    dome,
    cascades,
    atmo,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const time = world.time;
      if (!time.paused) time.t = (time.t + dt / DAY_SECONDS) % 1;

      // Sun path: rises in the east (+x), culminates in the south (+z), sets in the west.
      sunDirection(time.t, sd);
      world.sunDir.set(sd.x, sd.y, sd.z);
      const elev = Math.asin(Math.max(-1, Math.min(1, sd.y))) * DEG;
      const storm = world.storm;
      const pm = Math.max(0, Math.min(1, 0.5 - sd.x * 2.5));
      evaluateLight(elev, pm, storm, L);

      // Integration (storm nights): the storm air is lit by what lights the land, so on a
      // storm night the dust is nearly as dark as a clear night, not a lit tan wall that the
      // night exposure then lifts (the old sky floored the storm tint at 0.05 at night instead
      // of 0.35). The table's storm sky / fog colours are scaled down with the night.
      if (storm > 0 && L.night > 0) {
        const k = 1 - 0.85 * L.night * Math.min(1, storm * 1.5);
        for (let c = 0; c < 3; c++) {
          L.zenith[c] *= k;
          L.horizon[c] *= k;
          L.horizonSun[c] *= k;
          L.beltCol[c] *= k;
        }
      }

      // --- Sky and fog colours.
      uniforms.uZenith.value.fromArray(L.zenith);
      uniforms.uHorizon.value.fromArray(L.horizon);
      uniforms.uHorizonSun.value.fromArray(L.horizonSun);
      uniforms.uBeltCol.value.fromArray(L.beltCol);
      uniforms.uBelt.value = L.belt;
      world.fogColor.fromArray(L.horizon);
      scene.fog.color.copy(world.fogColor);
      fogSunColor.x = L.horizonSun[0];
      fogSunColor.y = L.horizonSun[1];
      fogSunColor.z = L.horizonSun[2];
      fogSun.x = sd.x;
      fogSun.y = sd.y;
      fogSun.z = sd.z;

      // Sun radiance for the disc / aureole / fog glow (zero once it is below the horizon).
      const sunVis = L.keyIsSun ? Math.max(0, Math.min(1, (elev + 1.0) / 1.5)) : 0;
      const sunE = L.keyIsSun ? L.keyE : 0;
      uniforms.uSunRad.value.set(L.keyCol[0], L.keyCol[1], L.keyCol[2]).multiplyScalar(sunE * sunVis);
      // Forward scatter around the sun: grows with dust and at low sun.
      const glowK = 0.06 * Math.min(2.5, L.betaDust / 1.2e-4) * (1 + 2 * Math.max(0, 1 - Math.abs(elev) / 15)) * (L.keyIsSun ? 1 : 0);
      fogGlow.x = L.keyCol[0] * L.keyE * glowK;
      fogGlow.y = L.keyCol[1] * L.keyE * glowK;
      fogGlow.z = L.keyCol[2] * L.keyE * glowK;

      // Fog density and base height.
      fogSampleTimer -= dt;
      if (fogSampleTimer <= 0 || fogBaseSnap) {
        fogTarget = sampleFogBase();
        fogSampleTimer = 0.25;
      }
      if (fogBaseSnap || Math.abs(fogTarget - fogBase) > 200) fogBase = fogTarget;
      else fogBase += (fogTarget - fogBase) * (1 - Math.exp(-dt / 5));
      fogBaseSnap = false;
      fogParams.x = L.betaDust;
      fogParams.y = 1 / L.hDust;
      fogParams.z = fogBase;
      fogAir.z = quality.viewDistance;
      // look-terrain T4: ground haze (Medium+) and the air's own in-scatter colour.
      fogParams.w = quality.name === 'low' ? 0 : hazeBeta(elev, storm) * (atmo.hazeScale ?? 1);
      fogAir.w = 1 / HAZE_H;
      airColor(L.zenith, L.horizon, fogAirCol);
      // Plain fallback for any material that bypasses the patched chunk.
      scene.fog.density = Math.sqrt(L.betaDust);

      uniforms.uSunDir.value.copy(world.sunDir);
      uniforms.uSpaceSun.value.copy(world.sunDir);
      uniforms.uNight.value = L.night;
      uniforms.uTime.value = t % 3600;
      uniforms.uStorm.value = storm;
      uniforms.uMie.value = Math.min(2.5, L.betaDust / 1.5e-4) * (1 + Math.max(0, 1 - Math.abs(elev) / 20));
      uniforms.uAirTau.value = 0.06 + 0.25 * Math.min(2, L.betaDust / 2e-4) * 0.2;

      // --- Key light: the sun by day (direction clamped to +3 deg in the afterglow), the
      // planet's ring-light by night. The source swaps at zero intensity (-9 deg).
      if (L.keyIsSun) {
        const minY = Math.sin(L.keyElevClamp / DEG);
        if (sd.y < minY) {
          const hl = Math.hypot(sd.x, sd.z) || 1;
          const ch = Math.cos(L.keyElevClamp / DEG);
          lightDir.set((sd.x / hl) * ch, minY, (sd.z / hl) * ch);
        } else lightDir.copy(world.sunDir);
      } else {
        lightDir.copy(RING_LIGHT_DIR);
      }
      sun.color.fromArray(L.keyCol);
      sun.intensity = L.keyE;
      world.sunColor.copy(sun.color).multiplyScalar(sun.intensity);

      hemi.color.fromArray(L.skyCol).multiplyScalar(L.skyE);
      hemi.groundColor.fromArray(L.bounce);
      hemi.intensity = 1;
      // Integration (storm nights): the old sky lifted storm exposure by day only. The table
      // already lowers exposure in storms (x(1 - 0.15 storm)) and never raises it at night,
      // which keeps that behaviour; the storm ambient is darkened at night like the fog.
      if (storm > 0 && L.night > 0) hemi.color.multiplyScalar(1 - 0.5 * L.night * Math.min(1, storm * 1.5));
      renderer.toneMappingExposure = L.exposure;

      // --- Shared uniforms.
      A.uSunDir.value.copy(world.sunDir);
      A.uKeyDir.value.copy(lightDir);
      A.uSunCol.value.fromArray(L.keyCol);
      A.uSunE.value = L.keyE;
      A.uSkyCol.value.fromArray(L.skyCol);
      A.uSkyE.value = L.skyE;
      A.uBounceCol.value.fromArray(L.bounce);
      A.uFogHorizon.value.fromArray(L.horizon);
      A.uFogSunSide.value.fromArray(L.horizonSun);
      A.uBetaDust.value = L.betaDust;
      A.uHDust.value = L.hDust;
      A.uFogBase.value = fogBase;
      A.uExposure.value = L.exposure;
      A.uShadowStrength.value = L.shadowStrength;
      A.uNight.value = L.night;
      A.uStorm.value = storm;

      // --- Cascaded shadows around the camera.
      cascades.setStrength(L.shadowStrength);
      // The cascades follow the continuous key direction (no quantised hops: at golden hour a
      // 0.17 deg step moved every shadow at once, visibly). Only a source swap (sun <->
      // ring-light) forces all cascades to re-render in the same frame.
      const fromSun = L.keyIsSun || elev > KEY_SWAP_ELEV;
      const swapped = shadowFromSun !== fromSun;
      shadowFromSun = fromSun;
      camera.getWorldDirection(camDir);
      cascades.update(lightDir, camera.position, camDir, world.heightAt, swapped);

      dome.position.copy(camera.position);
      dome.scale.setScalar(camera.far * 0.9);
      // look-terrain T2: far ranges and sky layers.
      layers.update(dt, time.t, L.betaDust, world.wind ? world.wind.dir : { x: 1, y: 0 }, world.wind ? world.wind.strength : 0.4);
      ranges.update(camera, L, Math.max(0, Math.min(1, (elev + 1) / 6)));
    },
    dispose() {
      offQuality();
      offTeleport();
      cascades.dispose();
      ranges.dispose();
      layers.dispose();
      scene.remove(dome, sun, sun.target, hemi);
      dome.geometry.dispose();
      domeMat.dispose();
      sun.dispose();
      if (world.atmo === atmo) delete world.atmo;
    },
  };
}
