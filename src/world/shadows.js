/**
 * Cascaded sun shadows for every built-in lit material, with no per-material setup.
 *
 * How it works
 * - The sun (`ctx.systems.world.sky.sun`, a DirectionalLight) is cascade 0. Cascades 1..N-1
 *   are extra shadow-casting DirectionalLights with intensity 0 that only own a shadow map.
 *   All of them are fixed-size, texel-snapped boxes around the camera, pushed forward along
 *   the view direction, so they never shimmer when the camera moves or turns.
 * - `installCascadeChunks()` (called by `installAtmosphere()` at boot) patches three's
 *   `lights_fragment_begin` and `shadowmap_pars_fragment` chunks: the directional-light loop
 *   takes the sun's shadow from `swCascadeShadow()` (finest cascade containing the fragment,
 *   blended over the outer 12% of each box) and skips the helper lights entirely. Every
 *   MeshStandard / Physical / Lambert / Phong material - including ones extended with
 *   onBeforeCompile - receives the cascades without calling anything. After the loop
 *   `directLight` still holds the (shadowed) sun, so code injected after
 *   `#include <lights_fragment_begin>` keeps working.
 * - Custom ShaderMaterials with `lights: true` that include `shadowmap_pars_fragment` can call
 *   `swCascadeShadow()` themselves (returns 0..1, 1 = lit, already scaled by shadow strength).
 *
 * Contract: the cascade lights must be the first shadow-casting directional lights in the
 * scene (three sorts shadow casters first, in scene order; sky.js adds them at boot, before
 * any other system). Another package adding a shadow-casting DirectionalLight must add it
 * after the sky system is created. See docs/notes/lighting.md.
 * @module world/shadows
 */
import * as THREE from 'three';

/** Maximum cascades the shader supports. */
export const MAX_CASCADES = 4;

/**
 * Cascade half-sizes (metres) per quality preset, finest first. Map size comes from
 * `quality.shadowMapSize`.
 */
export const CASCADE_PRESETS = {
  low: [90],
  medium: [40, 160],
  high: [22, 100, 320],
  ultra: [18, 80, 400],
};

/**
 * Cascades with an index below this re-render every frame; the others alternate frames
 * (static world, slow sun, boxes fixed in world space between snaps).
 */
export const FULL_RATE_CASCADES = 1;

/**
 * Static-world refresh (scale/perf). With nothing moving in the boxes (no Waker, not riding;
 * on foot the Caller has his own map), a cascade is only re-rendered when its box has moved
 * by `move` of its half size, the light has turned by enough to shift a caster's
 * `casterH`-metre shadow one texel, or `maxAge` frames have passed. Until then the old map
 * and the matrix it was rendered with stay in use together, so nothing shimmers or slides.
 */
export const STATIC_REFRESH = { move: 0.03, casterH: 20, maxAge: 30 };

/**
 * Hints from moving casters: set `moving` while something that is not the Waker casts into
 * the sun's cascades (the Caller when his own map is off), so the cascades stay full rate.
 */
export const shadowHints = { moving: false };

/** Layer of the Caller's coarse shadow casters (player/riderMesh.js RIDER_CAST_LAYER). */
export const CASTER_LAYER = 6;

/**
 * Whether a cascade must re-render this frame (pure, tested).
 * @param {{ forced: boolean, dynamic: boolean, index: number, frame: number,
 *   moved: number, turned: number, age: number, halfSize: number, texel: number }} s
 */
export function cascadeDue(s) {
  if (s.forced) return true;
  if (s.dynamic) return s.index < FULL_RATE_CASCADES || s.frame % 2 === s.index % 2;
  if (s.age >= STATIC_REFRESH.maxAge) return true;
  if (s.moved > s.halfSize * STATIC_REFRESH.move) return true;
  return s.turned * STATIC_REFRESH.casterH > s.texel;
}

/**
 * Shadow parameters for one cascade (pure, tested).
 * @param {number} halfSize   metres
 * @param {number} mapSize    texels
 * @returns {{ texel: number, normalBias: number, depthBiasM: number, radius: number, lightDist: number, depthRange: number, forward: number }}
 */
export function cascadeParams(halfSize, mapSize) {
  const texel = (2 * halfSize) / mapSize;
  return {
    texel,
    // Normal offset in metres: 1.4 texels kills grazing-sun acne on dunes. Coarse maps
    // (Low: 18 cm texels) cap it at 0.8 texel, or the Caller's shadow detaches from the feet.
    normalBias: texel * (texel > 0.1 ? 0.8 : 1.4),
    // Constant depth bias along the light ray, metres (same cap on coarse maps).
    depthBiasM: 0.03 + texel * (texel > 0.1 ? 0.35 : 0.6),
    // PCF radius in texels. three's PCF is 5 Vogel taps rotated per pixel: wider kernels only
    // add screen-locked grain, so stay between 1 and 1.5 texels.
    radius: Math.min(1.5, Math.max(1, 0.06 / texel)),
    // Light placed this far towards the sun from the box centre (casters up to here count).
    lightDist: Math.max(700, halfSize * 3),
    // Total depth of the box (light -> far plane): long enough for low-sun receivers.
    depthRange: Math.max(1600, halfSize * 3 + Math.min(4000, halfSize * 6)),
    // Box centre is pushed this far ahead of the camera, horizontally.
    forward: halfSize * 0.55,
  };
}

/**
 * Snap a coordinate to a whole number of texels.
 * @param {number} v
 * @param {number} texel
 */
export function snapToTexel(v, texel) {
  return Math.round(v / texel) * texel;
}

// ---------------------------------------------------------------------------------------
// Shader chunk patch

function cascadeBlock(i) {
  return /* glsl */ `
	#if NUM_DIR_LIGHT_SHADOWS > ${i}
	if ( swRemain > 0.002 && ${i === 0 ? 'true' : `swShadowInfo.x > ${i}.5`} ) {
		vec3 swP${i} = vDirectionalShadowCoord[ ${i} ].xyz / vDirectionalShadowCoord[ ${i} ].w;
		vec2 swE${i} = abs( swP${i}.xy * 2.0 - 1.0 );
		float swW${i} = ( 1.0 - smoothstep( 0.86, 0.98, max( swE${i}.x, swE${i}.y ) ) ) * step( swP${i}.z, 1.0 );
		if ( swW${i} > 0.0 ) {
			float swS${i} = getShadow( directionalShadowMap[ ${i} ], directionalLightShadows[ ${i} ].shadowMapSize, 1.0, directionalLightShadows[ ${i} ].shadowBias, directionalLightShadows[ ${i} ].shadowRadius, vDirectionalShadowCoord[ ${i} ] );
			swLit -= swRemain * swW${i} * ( 1.0 - swS${i} );
			swRemain *= 1.0 - swW${i};
		}
	}
	#endif`;
}

const CASCADE_FN = /* glsl */ `
// Sun shadow of this fragment after the light loop (1 = lit, cascades blended, strength
// applied). Always declared so custom code can read it after lights_fragment_begin.
float swSunShadow = 1.0;
// v2-light step 3 (directional ambient): the sun-side horizon's extra irradiance, key azimuth.
#define SW_AMBIENT
uniform vec4 swHorSun;
uniform vec4 swKeyH;
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
// x = number of live sun cascades (world/shadows.js). Shared by reference across materials.
uniform vec4 swShadowInfo;
// Sandwake cascaded sun shadow (world/shadows.js): finest cascade that contains the
// fragment, blended into the next one over each box's outer rim. 1 = lit.
float swCascadeShadow() {
	float swLit = 1.0;
	float swRemain = 1.0;
	${[0, 1, 2, 3].map(cascadeBlock).join('\n')}
	return mix( 1.0, swLit, directionalLightShadows[ 0 ].shadowIntensity );
}
#endif
`;

const DIR_LOOP_RE = /(for \( int i = 0; i < NUM_DIR_LIGHTS; i \+\+ \) \{)([\s\S]*?)(\}\s*#pragma unroll_loop_end)/;

const DIR_LOOP_BODY = /* glsl */ `
		// Light 0 is the sun; lights 1..swShadowInfo.x-1 are its cascade helpers (skipped:
		// their maps are read by swCascadeShadow). Any other directional light, shadowed or
		// not, takes the stock path.
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX > 0 ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
		if ( swShadowInfo.x < float( UNROLLED_LOOP_INDEX ) + 0.5 ) {
		#else
		{
		#endif

		directionalLight = directionalLights[ i ];

		getDirectionalLightInfo( directionalLight, directLight );

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
			#if UNROLLED_LOOP_INDEX == 0
			swSunShadow = ( directLight.visible && receiveShadow ) ? swCascadeShadow() : 1.0;
			directLight.color *= swSunShadow;
			#else
			directionalLightShadow = directionalLightShadows[ i ];
			directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
			#endif
		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

		}

	`;

let chunksInstalled = false;
/** Shared uniform value (plain object so material clones keep the reference). x = cascade count. */
const shadowInfo = { x: 1, y: 0, z: 0, w: 0 };

/** Directional ambient inputs, written by sky.js every frame (plain objects, shared by reference). */
export const ambientInfo = { horSun: { x: 0, y: 0, z: 0, w: 0 }, keyH: { x: 1, y: 0, z: 0, w: 0 } };

// After the hemisphere light. The hemisphere only knows up from down: walls facing the glowing
// side of the sky turn warm, the others stay blue. And the bounce comes from lit ground, so it
// goes quiet where the sun is shadowed (the terrain has its own bounce term, SW_Q).
const AMBIENT_BODY = /* glsl */ `
	#if ( NUM_HEMI_LIGHTS > 0 ) && defined( SW_AMBIENT )
	{
		vec3 swNw = inverseTransformDirection( geometryNormal, viewMatrix );
		irradiance += swHorSun.xyz * max( dot( swNw.xz, swKeyH.xz ), 0.0 );
		#ifndef SW_Q
		irradiance -= hemisphereLights[ 0 ].groundColor * ( 0.5 - 0.5 * swNw.y ) * 0.45 * ( 1.0 - swSunShadow );
		#endif
	}
	#endif
`;
const HEMI_RE = /#if \( NUM_HEMI_LIGHTS > 0 \)[\s\S]*?#pragma unroll_loop_end\s*#endif/;

/**
 * Uniforms to merge into a custom ShaderMaterial with `lights: true` that includes
 * `shadowmap_pars_fragment` and `lights_fragment_begin`.
 * @returns {Record<string, { value: any }>}
 */
export function cascadeUniforms() {
  return { swShadowInfo: { value: shadowInfo }, swHorSun: { value: ambientInfo.horSun }, swKeyH: { value: ambientInfo.keyH } };
}
/** True once the shader patch is in place (false means three changed and we fell back). */
export let cascadesPatched = false;

/**
 * Patch three's light loop so the sun samples all cascades. Idempotent; logs and falls back
 * to the stock single-map shadow if three's chunk text changed.
 */
export function installCascadeChunks() {
  if (chunksInstalled) return;
  chunksInstalled = true;
  const lfb = THREE.ShaderChunk.lights_fragment_begin;
  const start = lfb.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const m = start >= 0 ? DIR_LOOP_RE.exec(lfb.slice(start)) : null;
  if (!m) {
    console.warn('[shadows] three.js light loop changed; cascades fall back to the sun map only');
    return;
  }
  const at = start + m.index;
  THREE.ShaderChunk.lights_fragment_begin = lfb.slice(0, at) + m[1] + DIR_LOOP_BODY + m[3] + lfb.slice(at + m[0].length);
  if (HEMI_RE.test(THREE.ShaderChunk.lights_fragment_begin)) {
    THREE.ShaderChunk.lights_fragment_begin = THREE.ShaderChunk.lights_fragment_begin.replace(HEMI_RE, (s) => s + AMBIENT_BODY);
  } else console.warn('[shadows] three.js hemisphere block changed; no directional ambient');
  THREE.ShaderChunk.shadowmap_pars_fragment += CASCADE_FN;
  // Every built-in lit material gets the shared cascade-count uniform (by reference).
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && lib.uniforms.directionalLightShadows) Object.assign(lib.uniforms, cascadeUniforms());
  }
  cascadesPatched = true;
}

// ---------------------------------------------------------------------------------------

/**
 * Cascade manager. `sun` is cascade 0; helper lights are created here.
 * @param {{ scene: THREE.Scene, quality: any }} ctx
 * @param {THREE.DirectionalLight} sun
 */
export function createCascadedShadows(ctx, sun) {
  const { scene, quality } = ctx;
  /** @type {THREE.DirectionalLight[]} */
  const lights = [sun];
  /** @type {ReturnType<typeof cascadeParams>[]} */
  let params = [];
  let sizes = [];
  let frame = 0;
  let forceAll = true;
  /** Per cascade: centre, light direction and frame of the last render. */
  const last = [];
  /** Cascade renders skipped / done since load (tools/perf.mjs reads these). */
  const counts = { rendered: 0, skipped: 0 };
  sun.shadow.camera.layers.enable(CASTER_LAYER);
  const st = /** @type {any} */ (ctx).state;

  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const c = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);

  function configure() {
    sizes = (quality.shadowCascades && quality.shadowCascades.length ? quality.shadowCascades : CASCADE_PRESETS[quality.name] || [quality.shadowRange || 120]).slice(0, cascadesPatched ? MAX_CASCADES : 1);
    const mapSize = quality.shadowMapSize;
    // Grow / shrink the helper list. Helpers are added right after the sun so they stay
    // ahead of any shadow caster another system adds later.
    while (lights.length < sizes.length) {
      const l = new THREE.DirectionalLight(0xffffff, 0);
      l.name = `sun-cascade-${lights.length}`;
      l.castShadow = true;
      scene.add(l);
      scene.add(l.target);
      lights.push(l);
    }
    while (lights.length > sizes.length) {
      const l = lights.pop();
      scene.remove(l, l.target);
      l.dispose();
    }
    params = sizes.map((r) => cascadeParams(r, mapSize));
    shadowInfo.x = sizes.length;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      const p = params[i];
      const r = sizes[i];
      const cam = l.shadow.camera;
      cam.left = -r;
      cam.right = r;
      cam.top = r;
      cam.bottom = -r;
      cam.near = 1;
      cam.far = p.depthRange;
      cam.updateProjectionMatrix();
      l.shadow.bias = -p.depthBiasM / (cam.far - cam.near);
      l.shadow.normalBias = p.normalBias;
      l.shadow.radius = p.radius;
      if (l.shadow.mapSize.x !== mapSize) {
        l.shadow.mapSize.set(mapSize, mapSize);
        if (l.shadow.map) {
          l.shadow.map.dispose();
          l.shadow.map = null;
        }
      }
      l.shadow.autoUpdate = false;
      l.shadow.needsUpdate = true;
    }
    forceAll = true;
  }

  return {
    lights,
    configure,
    /** Half-sizes of the active cascades, finest first. */
    get sizes() {
      return sizes;
    },
    counts,
    /** Force every cascade to re-render next frame (teleports, quality changes). */
    invalidate() {
      forceAll = true;
    },
    /**
     * Place the cascades. Call once per frame after the sun direction is final.
     * @param {THREE.Vector3} lightDir   unit vector towards the light (shadow basis, quantised by the caller)
     * @param {THREE.Vector3} camPos
     * @param {THREE.Vector3} camDir     camera forward (any length)
     * @param {(x: number, z: number) => number} groundAt  terrain height: each box is centred on the ground it covers
     * @param {boolean} dirChanged       true if lightDir changed since last frame
     */
    update(lightDir, camPos, camDir, groundAt, dirChanged) {
      frame++;
      // Mirror the sun's shadow-camera layers (e.g. the Waker's shadow-proxy layer) to every
      // cascade, so a caster enabled on `sky.sun.shadow.camera` casts into all of them.
      const mask = sun.shadow.camera.layers.mask;
      for (let i = 1; i < lights.length; i++) lights[i].shadow.camera.layers.mask = mask;
      right.crossVectors(Y, lightDir);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      up.crossVectors(lightDir, right);
      fwd.set(camDir.x, 0, camDir.z);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      fwd.normalize();
      const all = forceAll || dirChanged;
      forceAll = false;
      // Something big moves through the boxes: the Waker, or the Caller casting while riding.
      const dynamic = !st || shadowHints.moving || !!st.worm?.present || st.mode === 'riding' || st.mode === 'mounting';
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i];
        const p = params[i];
        c.copy(camPos).addScaledVector(fwd, p.forward);
        const L0 = last[i] || (last[i] = { x: Infinity, z: Infinity, d: new THREE.Vector3(), frame: -1e9 });
        const due = cascadeDue({
          forced: all,
          dynamic,
          index: i,
          frame,
          moved: Math.hypot(c.x - L0.x, c.z - L0.z),
          turned: L0.d.distanceTo(lightDir),
          age: frame - L0.frame,
          halfSize: sizes[i],
          texel: p.texel,
        });
        if (!due) {
          counts.skipped++;
          continue;
        }
        counts.rendered++;
        L0.x = c.x;
        L0.z = c.z;
        L0.d.copy(lightDir);
        L0.frame = frame;
        c.y = groundAt(c.x, c.z);
        const a = snapToTexel(c.dot(right), p.texel);
        const b = snapToTexel(c.dot(up), p.texel);
        const d = c.dot(lightDir);
        l.target.position.copy(right).multiplyScalar(a).addScaledVector(up, b).addScaledVector(lightDir, d);
        l.position.copy(l.target.position).addScaledVector(lightDir, p.lightDist);
        l.updateMatrixWorld();
        l.target.updateMatrixWorld();
        l.shadow.needsUpdate = true;
      }
    },
    /** @param {number} strength 0..1, applied once to the blended cascades */
    setStrength(strength) {
      for (const l of lights) l.shadow.intensity = strength;
    },
    dispose() {
      for (let i = 1; i < lights.length; i++) {
        scene.remove(lights[i], lights[i].target);
        lights[i].dispose();
      }
      lights.length = 1;
    },
  };
}
