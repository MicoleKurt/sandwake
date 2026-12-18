/**
 * Far terrain self-shadow ("dunes shadow other dunes kilometres away"), beyond the reach of
 * the sun's shadow map. Shadow-height maps are baked off the main thread along the sun
 * direction (terrainShadowCore.js explains the encoding) at two levels:
 *   near - 1024 m square at 2 m texels, re-centred on the camera every ~160 m,
 *   far  - the whole charted region (+1.2 km margin) at 18.75 m texels, B-spline filtered.
 * Each level is ONE RGBA16F texture: RG = the newest bake B, BA = the previous bake A shifted
 * into B's rect (the worker packs them). B is baked for where the sun WILL be when it lands
 * (the elevation rate is measured each frame), so the current sun sits between A and B and
 * the shader blends them by elevation: shadow edges sweep smoothly with the sun, and the
 * per-texel extrapolation (d - t* dtan) covers the gap between bakes, so bakes are only
 * requested every ~0.025 in tan(elevation) (a few seconds at low sun).
 *
 * Public surface (documented in docs/notes/sand.md):
 *   uniforms   merge by reference into a ShaderMaterial / onBeforeCompile shader
 *   glsl       declares the uniforms and `float sandwakeTerrainShadow(vec3 worldPos)`
 *              (1 = lit, 0 = in terrain shadow; already 1 at night). It reads the ground's
 *              shadow at worldPos.xz, right for objects up to a few metres tall.
 *   install(material)  patch any MeshStandard / Physical / Lambert / Phong / Toon material so
 *              its directional (sun) light is multiplied by the terrain shadow.
 *   sampleAt(x, y, z)  CPU lookup (1 lit .. 0 shadow) for particles and vertex-lit things.
 *   setQuality(name)   Low keeps only the far level, re-baked less often.
 * @module world/terrainShadow
 */
import * as THREE from 'three';
import { sunParams } from './terrainShadowCore.js';
import { NEAR_N, NEAR_STEP, FAR_N } from './terrainShadowConfig.js';
import { fromHalf } from './halfFloat.js';
import { heightAt } from './heightfield.js';

export const TERRAIN_SHADOW_GLSL = /* glsl */ `
uniform sampler2D uTerrainShadowNear; // RG bake B (d, t*), BA bake A
uniform sampler2D uTerrainShadowFar;
uniform vec4 uTerrainShadowNearRect;  // x0, z0, 1/size, tan(elevation) of bake B
uniform vec4 uTerrainShadowFarRect;
uniform vec4 uTerrainShadowTanA;      // x near, y far: tan(elevation) of bake A
uniform vec4 uTerrainShadowSun;       // x: tan(elevation) now, y: strength, z: near live, w: far live
uniform vec2 uTerrainShadowBlend;     // A -> B blend weight: x near, y far
// Height of the shaded point above the ground (metres; 0 for the ground itself). Set by
// install({ lift }) before the call, so a point high on an object can see over a crest.
float sandwakeTsLift = 0.0;
float sandwakeTsEdge( vec2 uv ) {
	return min( min( uv.x, uv.y ), min( 1.0 - uv.x, 1.0 - uv.y ) );
}
// Cubic B-spline through four bilinear fetches (smooth shadow edges from coarse texels).
vec4 sandwakeTsBicubic( sampler2D t, vec2 uv, float n ) {
	vec2 st = uv * n - 0.5;
	vec2 i = floor( st );
	vec2 f = st - i;
	vec2 f2 = f * f;
	vec2 f3 = f2 * f;
	vec2 w0 = ( 1.0 - 3.0 * f + 3.0 * f2 - f3 ) / 6.0;
	vec2 w1 = ( 4.0 - 6.0 * f2 + 3.0 * f3 ) / 6.0;
	vec2 w2 = ( 1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3 ) / 6.0;
	vec2 w3 = f3 / 6.0;
	vec2 g0 = w0 + w1;
	vec2 g1 = w2 + w3;
	vec2 h0 = ( i - 0.5 + w1 / g0 ) / n;
	vec2 h1 = ( i + 1.5 + w3 / g1 ) / n;
	return g0.y * ( g0.x * textureLod( t, vec2( h0.x, h0.y ), 0.0 ) + g1.x * textureLod( t, vec2( h1.x, h0.y ), 0.0 ) )
		+ g1.y * ( g0.x * textureLod( t, vec2( h0.x, h1.y ), 0.0 ) + g1.x * textureLod( t, vec2( h1.x, h1.y ), 0.0 ) );
}
// One level: blend bakes A and B, each extrapolated to the current sun. cover = 0 outside.
float sandwakeTsLevel( vec4 s, vec4 r, float tanA, float w, float texelM, float trust0, out float cover ) {
	float tanNow = uTerrainShadowSun.x;
	float d = s.r - s.g * ( tanNow - r.w );
	float t = s.g;
	if ( w < 0.999 ) {
		d = mix( s.b - s.a * ( tanNow - tanA ), d, w );
		t = mix( s.a, s.g, w );
	}
	d -= sandwakeTsLift;
	// Penumbra grows with the occluder distance (sun disc 0.53 deg -> 0.0094 per metre),
	// and is never narrower than half a texel of this level on the ground.
	float pen = max( 0.35 + 0.0094 * t, 0.5 * texelM * max( tanNow, 0.03 ) );
	// Occluders closer than ~2 texels are crests the macro normal already shades (N.L);
	// trusting the map there would stair-step the terminator at the map resolution.
	float trust = smoothstep( trust0 * texelM, ( trust0 + 1.4 ) * texelM, t );
	return 1.0 - smoothstep( -pen, pen, d - 0.15 ) * trust;
}
float sandwakeTerrainShadow( vec3 wp ) {
	if ( uTerrainShadowSun.y <= 0.001 ) return 1.0;
	float s = 1.0;
	float cover = 0.0;
	if ( uTerrainShadowSun.z > 0.5 ) {
		vec2 uv = ( wp.xz - uTerrainShadowNearRect.xy ) * uTerrainShadowNearRect.z;
		cover = sandwakeTsEdge( uv );
		if ( cover > 0.0 ) {
			float c;
			s = sandwakeTsLevel( textureLod( uTerrainShadowNear, uv, 0.0 ), uTerrainShadowNearRect, uTerrainShadowTanA.x, uTerrainShadowBlend.x, 1.0 / ( uTerrainShadowNearRect.z * ${NEAR_N}.0 ), 1.2, c );
		}
	}
	// The far level only where the near map does not fully cover (it already holds distant
	// occluders), with a short cross-fade at the near map's border.
	float wNear = smoothstep( 0.0, 0.1, cover );
	if ( wNear < 1.0 && uTerrainShadowSun.w > 0.5 ) {
		vec2 uv = ( wp.xz - uTerrainShadowFarRect.xy ) * uTerrainShadowFarRect.z;
		if ( sandwakeTsEdge( uv ) > 0.0 ) {
			float c;
#if defined( SW_Q ) && SW_Q >= 2
			vec4 sfs = sandwakeTsBicubic( uTerrainShadowFar, uv, ${FAR_N}.0 );
#else
			vec4 sfs = textureLod( uTerrainShadowFar, uv, 0.0 ); // Medium / Low and other materials: bilinear
#endif
			float sf = sandwakeTsLevel( sfs, uTerrainShadowFarRect, uTerrainShadowTanA.y, uTerrainShadowBlend.y, 1.0 / ( uTerrainShadowFarRect.z * ${FAR_N}.0 ), 2.2, c );
			s = mix( sf, s, wNear );
		}
	}
	return mix( 1.0, s, uTerrainShadowSun.y );
}
`;

function makeMap(n) {
  const tex = new THREE.DataTexture(new Uint16Array(n * n * 4), n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.name = 'sandwake-terrain-shadow';
  tex.needsUpdate = true;
  return tex;
}

/** Re-bake when the predicted sun differs from the newest bake by this much (tan units). */
export const TAN_EPS = 0.025;
/** ...or its azimuth turned this much (radians). */
export const AZ_EPS = 0.02;
/** Re-centre the near map after this much camera travel, metres. */
const NEAR_RECENTRE = 160;
/** Minimum seconds between bakes of one level (worker duty cycle), per quality. */
const MIN_INTERVAL = { near: 0.5, far: 2.0 };
const MIN_INTERVAL_LOW = { near: 1e9, far: 5.0 };

/**
 * Blend weight between two bakes for the current elevation tangent.
 * @param {number} tanA
 * @param {number} tanB
 * @param {number} tanNow
 */
export function bakeBlend(tanA, tanB, tanNow) {
  const span = tanB - tanA;
  if (Math.abs(span) < 1e-6) return 1;
  const w = (tanNow - tanA) / span;
  return w < 0 ? 0 : w > 1 ? 1 : w;
}

/** Patch marker so a material is only patched once. */
const INSTALLED = Symbol('sandwakeTerrainShadow');

/**
 * @param {{ enabled?: boolean, renderer?: THREE.WebGLRenderer, quality?: string }} [opts]
 */
export function createTerrainShadow(opts = {}) {
  const levels = {
    near: { tex: makeMap(NEAR_N), rect: new THREE.Vector4(0, 0, 1, 0), n: NEAR_N, rg: null },
    far: { tex: makeMap(FAR_N), rect: new THREE.Vector4(0, 0, 1, 0), n: FAR_N, rg: null },
  };
  const uniforms = {
    uTerrainShadowNear: { value: levels.near.tex },
    uTerrainShadowFar: { value: levels.far.tex },
    uTerrainShadowNearRect: { value: levels.near.rect },
    uTerrainShadowFarRect: { value: levels.far.rect },
    uTerrainShadowTanA: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainShadowSun: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainShadowBlend: { value: new THREE.Vector2(1, 1) },
  };

  /** @type {Record<string, Worker|null>} */
  const workers = { near: null, far: null };
  const mk = () => ({ any: false, anyA: false, busy: false, cx: 1e9, cz: 1e9, tanE: -1, tanA: -1, ax: 0, az: 0, axA: 0, azA: 0, valid: 0, last: -1e9, ms: 0, stale: true, reset: false, bakes: 0, bakeMs: 0, uploadMs: 0 });
  const state = { near: mk(), far: mk(), rate: 0, farHeights: false, clock: 0 };
  let enabled = opts.enabled !== false;
  let lowQuality = opts.quality === 'low';
  let nextId = 1;
  let prevTan = null;

  /** Install a finished bake (B in RG, the previous bake in BA). */
  function onResult(m, which) {
    if (m.type === 'farHeights') {
      if (workers.near) workers.near.postMessage({ type: 'setFar', level: m.level }, [m.level.h.buffer]);
      state.farHeights = true;
      state.near.stale = true; // re-bake the near map now that distant occluders are known
      return;
    }
    const st = state[which];
    const L = levels[which];
    st.busy = false;
    L.tex.image.data = m.data;
    L.tex.needsUpdate = true;
    if (opts.renderer) {
      const t0 = performance.now();
      opts.renderer.initTexture(L.tex); // upload now, and time it
      st.uploadMs = performance.now() - t0;
    }
    L.rg = m.rg;
    L.rect.set(m.x0, m.z0, 1 / m.size, m.tanE);
    st.any = m.shadowed > 0;
    st.anyA = m.anyA;
    st.valid++;
    st.tanE = m.tanE;
    st.tanA = m.tanA;
    st.ax = m.ax;
    st.az = m.az;
    st.axA = m.axA;
    st.azA = m.azA;
    st.ms = m.ms;
    st.bakes++;
    st.bakeMs += m.ms;
  }

  try {
    if (typeof Worker !== 'undefined') {
      for (const k of ['near', 'far']) {
        // Literal form so Vite bundles the worker and its imports.
        const w = new Worker(new URL('./terrainShadow.worker.js', import.meta.url), { type: 'module' });
        w.onmessage = (ev) => onResult(ev.data, k);
        w.onerror = (err) => {
          console.warn('[terrainShadow] worker failed; far terrain shadows disabled', err);
          enabled = false;
        };
        workers[k] = w;
      }
    }
  } catch (err) {
    console.warn('[terrainShadow] workers unavailable; far terrain shadows disabled', err);
  }
  if (!workers.near || !workers.far) enabled = false;

  function request(which, sp, tanTarget, focus) {
    const st = state[which];
    const minI = (lowQuality ? MIN_INTERVAL_LOW : MIN_INTERVAL)[which];
    if (st.busy || state.clock - st.last < minI) return;
    let need = st.stale || !st.valid;
    // The sun moved: re-bake, unless the level holds no shadow and the sun is climbing
    // (shadows can only shrink then).
    const moved = Math.abs(st.tanE - tanTarget) > TAN_EPS || Math.abs(st.ax * sp.az - st.az * sp.ax) > AZ_EPS;
    if (moved && (st.any || st.anyA || state.rate < 0 || sp.tanE < 0.3)) need = true;
    const msg = { type: which, id: nextId++, ax: sp.ax, az: sp.az, tanE: Math.max(tanTarget, 0.004), reset: st.reset };
    if (which === 'near') {
      if (Math.hypot(focus.x - st.cx, focus.z - st.cz) > NEAR_RECENTRE) {
        need = true;
        // Snap the centre to whole texels so a re-centred map is texel-aligned with the old one.
        st.cx = Math.round(focus.x / NEAR_STEP) * NEAR_STEP;
        st.cz = Math.round(focus.z / NEAR_STEP) * NEAR_STEP;
      }
      msg.cx = st.cx;
      msg.cz = st.cz;
    }
    if (!need) return;
    st.busy = true;
    st.stale = false;
    st.reset = false;
    st.last = state.clock;
    workers[which].postMessage(msg);
  }

  /** Current blend weight of one level (1 = bake B only). */
  function blendOf(which, sp) {
    const st = state[which];
    if (st.valid < 2) return 1;
    // A bake from a different sun azimuth (after a time jump) is never blended in.
    if (st.axA * sp.ax + st.azA * sp.az < Math.cos(0.08)) return 1;
    return bakeBlend(st.tanA, st.tanE, sp.tanE);
  }

  const tmpSun = { tanE: 0, ax: 1, az: 0 };

  /**
   * Shadow depth lookup in one level's newest bake (CPU), or null outside it.
   * @returns {number|null} d extrapolated to the current sun
   */
  function levelD(which, x, z) {
    const L = levels[which];
    if (!L.rg) return null;
    const r = L.rect;
    const n = L.n;
    const fx = (x - r.x) * r.z * n - 0.5;
    const fz = (z - r.y) * r.z * n - 0.5;
    if (fx < 0 || fz < 0 || fx > n - 1.001 || fz > n - 1.001) return null;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const rg = L.rg;
    const at = (ii, jj, c) => fromHalf(rg[(jj * n + ii) * 2 + c]);
    const bl = (c) => {
      const a = at(i, j, c);
      const b = at(i + 1, j, c);
      const cc = at(i, j + 1, c);
      const d = at(i + 1, j + 1, c);
      return a + (b - a) * tx + (cc - a) * tz + (a - b - cc + d) * tx * tz;
    };
    return bl(0) - bl(1) * (tmpSun.tanE - r.w);
  }

  const api = {
    uniforms,
    glsl: TERRAIN_SHADOW_GLSL,
    state,
    /**
     * Patch a built-in lit material so its directional light falls into terrain shadow.
     * Chains any existing onBeforeCompile and program cache key. Safe to call twice.
     * `opts.lift` (integration): how the shaded point's height above the ground is found, so
     * a point high on an object sees over a crest that shades its foot (the bake is the
     * ground's shadow): 'origin' = height above the object's (or instance's) origin, which
     * must sit on the ground; or a GLSL float expression evaluated in the vertex shader after
     * `project_vertex` (`vSwTsWorld` holds the world position). Omit for ground-level things.
     * @param {THREE.Material} material
     * `opts.ground`: world height of the ground under the object (uniform, kept in
     * `material.userData.swTsGround`), for objects whose meshes do not sit at their origin.
     * @param {{ lift?: string, ground?: number }} [opts]
     * @returns {THREE.Material}
     */
    install(material, opts = {}) {
      if (!material || material[INSTALLED]) return material;
      material[INSTALLED] = true;
      const liftExpr =
        opts.lift === 'origin'
          ? '\n#ifdef USE_INSTANCING\n\tvSwTsWorld.y - ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).y\n#else\n\tvSwTsWorld.y - modelMatrix[ 3 ].y\n#endif\n'
          : opts.ground !== undefined
            ? 'vSwTsWorld.y - uSwTsGround'
            : opts.lift || '';
      const groundU = opts.ground !== undefined ? { value: opts.ground } : null;
      if (groundU) material.userData.swTsGround = groundU;
      const prevCompile = material.onBeforeCompile;
      const prevKey = material.customProgramCacheKey;
      material.onBeforeCompile = function (shader, renderer) {
        if (prevCompile) prevCompile.call(this, shader, renderer);
        Object.assign(shader.uniforms, uniforms);
        if (groundU) shader.uniforms.uSwTsGround = groundU;
        let vs = shader.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vSwTsWorld;${liftExpr ? '\nvarying float vSwTsLift;' : ''}${groundU ? '\nuniform float uSwTsGround;' : ''}`);
        // At the end of main(), not at <project_vertex>: other packages replace that chunk
        // (rocks, dressing); `transformed` (and anything they computed) is in scope there.
        const end = vs.lastIndexOf('}');
        vs = `${vs.slice(0, end)}
{
	vec4 swTsP = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	swTsP = instanceMatrix * swTsP;
#endif
	vSwTsWorld = ( modelMatrix * swTsP ).xyz;
}${liftExpr ? `\nvSwTsLift = max( 0.0, ${liftExpr} );` : ''}
${vs.slice(end)}`;
        shader.vertexShader = vs;
        let fs = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vSwTsWorld;\n${liftExpr ? 'varying float vSwTsLift;\n' : ''}${TERRAIN_SHADOW_GLSL}`);
        const liftSet = liftExpr ? 'sandwakeTsLift = vSwTsLift;\n' : '';
        const call = 'getDirectionalLightInfo( directionalLight, directLight );';
        const patched = `${call}\n\t\tdirectLight.color *= swTsK;`;
        if (fs.includes('#include <lights_fragment_begin>')) {
          fs = fs.replace('#include <lights_fragment_begin>', `${liftSet}float swTsK = sandwakeTerrainShadow( vSwTsWorld );\n${THREE.ShaderChunk.lights_fragment_begin.replace(call, patched)}`);
        } else if (fs.includes(call)) {
          fs = fs.replace(call, `${call}\n\t\t${liftSet}directLight.color *= sandwakeTerrainShadow( vSwTsWorld );`);
        }
        shader.fragmentShader = fs;
      };
      material.customProgramCacheKey = function () {
        return `${prevKey ? prevKey.call(this) : ''}|swts1${liftExpr ? '-lift' + (groundU ? 'g' : liftExpr) : ''}`;
      };
      material.needsUpdate = true;
      return material;
    },
    /**
     * CPU terrain shadow at a world point (1 lit, 0 in a dune's shadow), same model as the
     * shader, plus the point's height above the ground.
     * @param {number} x
     * @param {number} y
     * @param {number} z
     */
    sampleAt(x, y, z) {
      const sun = uniforms.uTerrainShadowSun.value;
      if (sun.y <= 0.001) return 1;
      tmpSun.tanE = sun.x;
      let d = sun.z > 0.5 ? levelD('near', x, z) : null;
      if (d === null && sun.w > 0.5) d = levelD('far', x, z);
      if (d === null) return 1;
      d -= Math.max(0, y - heightAt(x, z));
      const pen = 0.6;
      const k = Math.min(1, Math.max(0, (d - 0.15 + pen) / (2 * pen)));
      return 1 - sun.y * (k * k * (3 - 2 * k));
    },
    /** @param {string} name quality preset name */
    setQuality(name) {
      const low = name === 'low';
      if (low === lowQuality) return;
      lowQuality = low;
      state.near.stale = true;
    },
    /**
     * @param {THREE.Vector3} focus camera (or player) position
     * @param {THREE.Vector3} sunDir unit vector toward the sun
     * @param {number} [dt] frame seconds
     */
    update(focus, sunDir, dt = 1 / 60) {
      state.clock += dt;
      const sun = uniforms.uTerrainShadowSun.value;
      // Fade in from sun elevation -1 deg to +1.5 deg; off at night (ring light).
      const strength = enabled ? THREE.MathUtils.smoothstep(sunDir.y, -0.017, 0.026) : 0;
      const sp = sunParams(sunDir);
      // Elevation rate (tan per second), smoothed; a jump (debug.setTime) resets the bakes.
      if (prevTan !== null && dt > 0) {
        const d = sp.tanE - prevTan;
        if (Math.abs(d) > 0.02) {
          for (const st of [state.near, state.far]) {
            st.stale = true;
            st.reset = true;
            st.valid = Math.min(st.valid, 1);
          }
        } else {
          const r = Math.max(-0.02, Math.min(0.02, d / dt));
          state.rate += (r - state.rate) * Math.min(1, dt / 1.5);
        }
      }
      prevTan = sp.tanE;
      uniforms.uTerrainShadowBlend.value.set(blendOf('near', sp), blendOf('far', sp));
      uniforms.uTerrainShadowTanA.value.set(state.near.tanA, state.far.tanA, 0, 0);
      // A level whose bakes hold no shadow at all (high sun over open sand) is skipped.
      const live = (st) => (st.valid && (st.any || st.anyA) ? 1 : 0);
      sun.set(sp.tanE, strength, lowQuality ? 0 : live(state.near), live(state.far));
      if (!enabled || strength <= 0) return;
      // Bake for where the sun will be when the result lands (plus the minimum interval).
      for (const which of lowQuality ? ['far'] : ['near', 'far']) {
        const st = state[which];
        const minI = (lowQuality ? MIN_INTERVAL_LOW : MIN_INTERVAL)[which];
        const ahead = (st.ms > 0 ? st.ms / 1000 : which === 'near' ? 0.6 : 2.0) * 1.2 + Math.min(minI, 5);
        request(which, sp, sp.tanE + state.rate * ahead, focus);
      }
    },
    /** Bake statistics for perf logging: duty cycle (busy seconds per second) and upload ms. */
    stats() {
      const out = {};
      for (const k of ['near', 'far']) {
        const st = state[k];
        out[k] = { bakes: st.bakes, duty: state.clock > 0 ? st.bakeMs / 1000 / state.clock : 0, lastBakeMs: st.ms, lastUploadMs: st.uploadMs };
      }
      return out;
    },
    dispose() {
      for (const w of Object.values(workers)) if (w) w.terminate();
      for (const L of Object.values(levels)) L.tex.dispose();
    },
  };
  return api;
}

/**
 * Disabled-state uniforms with the same names (for materials built without a terrain
 * shadow instance, e.g. in tests): `sandwakeTerrainShadow()` returns 1.
 */
export function terrainShadowStubUniforms() {
  return {
    uTerrainShadowNear: { value: null },
    uTerrainShadowFar: { value: null },
    uTerrainShadowNearRect: { value: new THREE.Vector4(0, 0, 1, 0) },
    uTerrainShadowFarRect: { value: new THREE.Vector4(0, 0, 1, 0) },
    uTerrainShadowTanA: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainShadowSun: { value: new THREE.Vector4(0, 0, 0, 0) },
    uTerrainShadowBlend: { value: new THREE.Vector2(1, 1) },
  };
}
