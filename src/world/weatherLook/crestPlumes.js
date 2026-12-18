/**
 * Crest plumes (spec item 6): where a sharp crest separates the flow, the sheet climbing the
 * windward face shoots off the lip as one ragged curtain, carried several metres while it
 * sinks onto the slip face.
 *
 * Each brink draws a few ribbons along the streakline of the jet off its lip (a closed-form
 * arc: no per-particle state, nothing re-seeded on screen). Most lie in the plane of the crest
 * and the wind, wider than the gap to the next brink, so neighbours merge into one sheet; one
 * stands upright, and only shows when the plume is seen from the side. The dust on them is one
 * pattern in world space, streaming with the wind and fed by the sheet pattern at the lip, so
 * there is no card to see: only the streams. Lit by `dustLit` with the terrain shadow at their
 * height: bright above the crest's shadow line, dull and cool once they sink into the lee.
 * @module world/weatherLook/crestPlumes
 */
import * as THREE from 'three';
import { makeLookMaterial } from './dustKit.js';
import { TIER_MAX } from './tiers.js';
import { FIELD_W, FIELD_P } from './gustField.js';

/** Segments along a ribbon. */
const SEG = 8;

const VERT = /* glsl */ `
attribute vec4 aBrink;   // x, y, z, alpha (distance / list fade)
attribute vec2 aTan;     // crest tangent (xz)
attribute vec4 aSpr;     // seeds x, y, z and kind (0 flat, 1 upright)
varying vec2 vUv;
varying float vAlpha;
varying vec3 vP;
varying float vSun;
varying float vKind;
#include <fog_pars_vertex>
void main() {
	vec3 W = vec3( uFieldW.x, 0.0, uFieldW.y );
	vec3 T = vec3( aTan.x, 0.0, aTan.y );
	float v = position.x;
	float life = 1.2 + 0.5 * aSpr.x;
	float t = v * life;
	float U = 6.0 + 10.0 * uWindStr;
	float tau = 1.2;
	float lift = 0.5 + 1.5 * aSpr.z;
	vec3 c = aBrink.xyz + T * ( aSpr.y - 0.5 ) * 2.4
		+ W * ( U * tau * ( 1.0 - exp( -t / tau ) ) - 0.5 )
		+ vec3( 0.0, lift * t - 1.25 * t * t + 0.1, 0.0 );
	float gh = groundH( c.xz );
	c.y = max( c.y, gh + 0.12 );
	vec3 dir = normalize( W * U * exp( -t / tau ) + vec3( 0.0, lift - 2.5 * t, 0.0 ) );
	vec3 nrm = normalize( cross( T, dir ) );
	vec3 view = normalize( c - cameraPosition );
	float flat_ = 1.0 - aSpr.w;
	// Flat ribbons spread along the crest (wider than the gap between brinks); the upright one
	// spreads across the jet. Both widen as the dust disperses.
	vec3 across = mix( nrm, T, flat_ );
	float half_ = mix( 0.55, 2.3, flat_ ) * mix( 0.55, 1.5, v );
	vec3 wp = c + across * position.y * half_;
	wp.y = max( wp.y, groundH( wp.xz ) + 0.05 );
	// A sheet seen along its own plane is nothing: each kind fades as it turns edge-on, and the
	// other kind is then face-on.
	float face = mix( smoothstep( 0.3, 0.75, abs( dot( T, view ) ) ), smoothstep( 0.04, 0.3, abs( dot( nrm, view ) ) ), flat_ );
	// The sheet pattern at the lip feeds the plume: streams on the windward face continue into it.
	vec2 sr = fieldSR( aBrink.xz );
	float s1 = flowAt( vec2( ( sr.x - uFlowSheetA ) / 96.0, sr.y / 2.6 ) ).r;
	float feed = 0.55 + 0.45 * smoothstep( 0.2, 0.6, s1 );
	float camD = length( wp - cameraPosition );
	vAlpha = smoothstep( 3.0, 10.0, camD ) * aBrink.w * face * feed * ( 0.35 + 0.65 * gustAt( aBrink.xz ) ) * uActivity * groundOk( aBrink.xz )
		* smoothstep( 0.0, 0.06, v ) * pow( 1.0 - v, 1.3 );
	sandwakeTsLift = max( wp.y - gh, 0.0 );
	vSun = sandwakeTerrainShadow( wp );
	vUv = position.xy;
	vP = wp;
	vKind = aSpr.w;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
varying vec2 vUv;
varying float vAlpha;
varying vec3 vP;
varying float vSun;
varying float vKind;
#include <fog_pars_fragment>
void main() {
	float q = vUv.y;
	float edge = 1.0 - q * q;
	// One pattern in world space for every ribbon: streaks along the wind, streaming with it.
	vec2 sr = fieldSR( vP.xz );
	float across = sr.y + vP.y * mix( 0.0, 2.2, vKind );
	float n = 0.6 * flowAt( vec2( ( sr.x - uFlowSheetB * 2.0 ) / 32.0, across / 1.6 ) ).r
		+ 0.4 * flowAt( vec2( ( sr.x - uFlowSheetA * 3.0 ) / 96.0, across / 4.5 + 0.31 ) ).r;
	float a = vAlpha * edge * edge * ( 0.3 + 0.7 * smoothstep( 0.25, 0.6, n ) );
	if ( a < 0.003 ) discard;
	vec3 rd = normalize( vP - cameraPosition );
	vec3 col = dustLit( uDustAlb * 1.04, rd, vSun, 0.15 );
	gl_FragColor = vec4( col, min( a * 0.55, 0.5 ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

const smoothstepJ = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 * @param {() => number} rand
 */
export function createCrestPlumes(ctx, tier, rand) {
  const { scene } = ctx;
  const KMAX = TIER_MAX.plumeSprites;
  const MAX = TIER_MAX.brinks * KMAX;
  const geo = new THREE.InstancedBufferGeometry();
  const pos = new Float32Array((SEG + 1) * 2 * 3);
  const idx = [];
  for (let j = 0; j <= SEG; j++) {
    pos.set([j / SEG, -1, 0, j / SEG, 1, 0], j * 6);
    if (j < SEG) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const brink = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const tan = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2).setUsage(THREE.DynamicDrawUsage);
  const spr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aBrink', brink);
  geo.setAttribute('aTan', tan);
  geo.setAttribute('aSpr', spr);
  geo.instanceCount = 0;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  // Seeds per (brink slot, ribbon): fixed for the life of the system.
  const seeds = new Float32Array(MAX * 3);
  for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
  const mat = makeLookMaterial({ name: 'crest-plumes', vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9;
  mesh.name = 'crest-plumes';
  mesh.visible = false;
  scene.add(mesh);
  let K = tier.plumeSprites;
  /** Smoothed alpha per brink key, so list changes fade instead of popping. @type {Map<number, {f: number, gen: number}>} */
  const fades = new Map();
  let gen = 0;
  let version = -2;
  let settled = false;
  return {
    setTier(t) {
      tier = t;
      K = t.plumeSprites;
      version = -2;
    },
    /**
     * @param {number} dt
     * @param {{ visible: boolean, brinks: {x: number, y: number, z: number, tx: number, tz: number, d2: number, key: number}[],
     *   version: number, cam: {x: number, z: number}, range: number }} s
     */
    update(dt, s) {
      if (!s.visible || K <= 0) {
        if (mesh.visible || fades.size) {
          mesh.visible = false;
          fades.clear();
          version = -2;
        }
        return;
      }
      const list = s.brinks;
      const n = Math.min(list.length, tier.brinks);
      // Same list, every fade settled, camera within a step: nothing to rebuild or upload.
      const listChanged = s.version !== version;
      if (!listChanged && settled && (gen & 7) !== 0) {
        gen++;
        return;
      }
      version = s.version;
      gen++;
      // The curtain thins out toward the farthest brink kept, so it never just stops.
      const reach = n >= tier.brinks && n > 0 ? Math.min(s.range, Math.sqrt(list[n - 1].d2)) : s.range;
      const A = brink.array;
      const Tn = tan.array;
      const S = spr.array;
      const k = 1 - Math.exp(-(dt * (listChanged || !settled ? 1 : 8)) / 0.6);
      let m = 0;
      let moving = false;
      for (let i = 0; i < n; i++) {
        const b = list[i];
        const d = Math.hypot(b.x - s.cam.x, b.z - s.cam.z);
        const target = 1 - smoothstepJ(reach * 0.7, reach, d);
        let e = fades.get(b.key);
        if (!e) {
          e = { f: 0, gen };
          fades.set(b.key, e);
        }
        e.gen = gen;
        if (Math.abs(target - e.f) > 0.004) {
          e.f += (target - e.f) * k;
          moving = true;
        } else e.f = target;
        if (e.f < 0.01) continue;
        for (let j = 0; j < K; j++, m++) {
          A[m * 4] = b.x;
          A[m * 4 + 1] = b.y;
          A[m * 4 + 2] = b.z;
          A[m * 4 + 3] = e.f;
          Tn[m * 2] = b.tx;
          Tn[m * 2 + 1] = b.tz;
          // Seeds follow the brink (its key), not its place in the list, so a re-sort changes nothing.
          const q = (((((b.key % 4093) + 4093) % 4093) * KMAX + j) % MAX) * 3;
          S[m * 4] = seeds[q];
          S[m * 4 + 1] = seeds[q + 1];
          S[m * 4 + 2] = seeds[q + 2];
          S[m * 4 + 3] = j % 3 === 2 ? 1 : 0;
        }
      }
      if (listChanged) for (const [key, e] of fades) if (e.gen !== gen) fades.delete(key);
      settled = !moving;
      geo.instanceCount = m;
      for (const at of [brink, tan, spr]) {
        at.clearUpdateRanges();
        at.addUpdateRange(0, m * at.itemSize);
        at.needsUpdate = true;
      }
      mesh.visible = m > 0;
    },
    dispose() {
      scene.remove(mesh);
      geo.dispose();
      mat.dispose();
    },
  };
}

export { FIELD_W, FIELD_P };
