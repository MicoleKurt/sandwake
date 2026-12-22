/**
 * Saltation sheet (spec item 4): blowing sand on the ground, in a storm and in a windy calm.
 * Terrain-hugging shells (two nested grids snapped to their own lattice so vertices never swim,
 * heights from the ground window) carry sinuous streamers ("sand snakes") that run with the wind,
 * climb windward slopes, die in the lee of slip faces, part round the Caller and go dull and
 * cool in a dune's shadow. Lit like the sand they came from (`dustLit`).
 * @module world/weatherLook/saltation
 */
import * as THREE from 'three';
import { makeLookMaterial, DUST_ALBEDO } from './dustKit.js';
import { groundSandAt } from '../terrainLook/propLook.js';

/** Inner grid: 96 cells at 0.75 m (+-36 m); outer grid: 96 cells sized to the tier radius. */
const N = 96;
const INNER_CELL = 0.75;
const FADE_R = 34;
const SHELLS = [
  [0.08, 1.0],
  [0.35, 0.7],
  [0.9, 0.45],
];

const VERT = /* glsl */ `
attribute vec2 aShell;   // height offset m, layer alpha
uniform vec3 uGrid;      // cell m, snapped origin x, z
uniform float uLift;     // shell height scale: 10-30 cm in a breeze, up to 1-2 m in a storm
varying vec3 vP;
varying vec3 vN;
varying float vSunVis;
varying float vLayer;
varying float vK;
#include <fog_pars_vertex>
void main() {
	vec2 xz = uGrid.yz + position.xz * uGrid.x;
	float h = groundH( xz );
	float e = max( uGrid.x, 0.75 );
	float hx = groundH( xz + vec2( e, 0.0 ) ) - groundH( xz - vec2( e, 0.0 ) );
	float hz = groundH( xz + vec2( 0.0, e ) ) - groundH( xz - vec2( 0.0, e ) );
	vN = normalize( vec3( -hx, 2.0 * e, -hz ) );
	float dist = length( xz - cameraPosition.xz );
	vec3 wp = vec3( xz.x, h + aShell.x * uLift + 0.004 * dist, xz.y );
	sandwakeTsLift = aShell.x * uLift;
	vSunVis = sandwakeTerrainShadow( wp );
	vP = wp;
	vLayer = aShell.y;
	vK = aShell.x;
	// Drawn a little nearer along its own view ray (same pixel): the grid's chords cut under a
	// dune that curves up, and the depth test chopped the streams off along the crest.
	vec3 toCam = cameraPosition - wp;
	float camD = length( toCam );
	vec4 mvPosition = viewMatrix * vec4( wp + toCam / max( camD, 1e-3 ) * min( 0.6, 0.05 + 0.015 * camD ), 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform float uSheetAlpha;
uniform vec3 uSheetAlb;  // the dust, in the colour of the region's sand
uniform vec2 uRange;     // fade in from, fade out to (m)
uniform float uInner;    // 1 inner grid, 0 outer grid
varying vec3 vP;
varying vec3 vN;
varying float vSunVis;
varying float vLayer;
varying float vK;
#include <fog_pars_fragment>
float sat( float v ) { return clamp( v, 0.0, 1.0 ); }
void main() {
	float d = length( vP.xz - cameraPosition.xz );
	float fade = uInner > 0.5 ? 1.0 - smoothstep( ${(FADE_R - 8).toFixed(1)}, ${FADE_R.toFixed(1)}, d )
		: smoothstep( ${(FADE_R - 8).toFixed(1)}, ${FADE_R.toFixed(1)}, d ) * ( 1.0 - smoothstep( uRange.x, uRange.y, d ) );
	fade *= groundOk( vP.xz ) * smoothstep( 1.5, 5.0, d );
	if ( fade * uSheetAlpha < 0.002 ) discard;
	vec2 sr = fieldSR( vP.xz );
	float layer = vK * 3.7;
	// Streamers meander: the crosswind coordinate is bent by a slow soft field.
	float bend = flowAt( vec2( ( sr.x - uFlowSheetA * 0.5 ) / 192.0, sr.y / 48.0 + layer ) ).g - 0.5;
	float r = sr.y + bend * 9.0;
	// Sand snakes: ribbons a hand to a stride wide and tens of metres long.
	float s1 = flowAt( vec2( ( sr.x - uFlowSheetA ) / 96.0, r / 2.6 + layer ) ).r;
	float s2 = flowAt( vec2( ( sr.x - uFlowSheetB ) / 32.0, r / 0.9 + 0.37 + layer ) ).r;
	// Too far to resolve a ribbon, the pair of them is an even veil (no speckle at a distance).
	float fine = 1.0 - smoothstep( 25.0, 70.0, d );
	float g = gustAt( vP.xz );
	float th = mix( 0.8, 0.26, uActivity * uActivity * ( 0.5 + 0.5 * g ) );
	float snakes = smoothstep( th, th + mix( 0.3, 0.16, fine ), mix( 0.75 * s1 + 0.2, 0.6 * s1 + 0.4 * s2, fine ) );
	// In a storm the whole surface is moving: an even running layer under the streams.
	float base = 0.6 * smoothstep( 0.25, 0.9, uStorm ) * ( 0.6 + 0.4 * g );
	snakes = base + ( 1.0 - base ) * snakes;
	// Windward slopes and flats carry it, the lee under a slip face is dead air.
	float wf = dot( vN.xz, -uFieldW );
	float windF = smoothstep( -0.5, -0.05, wf ) * ( 1.0 + 0.25 * smoothstep( 0.05, 0.3, wf ) );
	vec3 rd = normalize( vP - cameraPosition );
	float graze = clamp( 0.35 / max( dot( vN, -rd ), 0.08 ), 1.0, 3.0 );
	// Wake round the Caller: a clear wedge downwind, brighter streams beside it.
	vec2 rel = vP.xz - uBody.xz;
	float ws = dot( rel, uFieldW );
	float wr = dot( rel, vec2( -uFieldW.y, uFieldW.x ) );
	// A clear wedge about 0.6 m wide and 2.5 m long in the body's lee, denser streams beside it.
	float wedge = smoothstep( -0.25, 0.15, ws ) * ( 1.0 - smoothstep( 1.6, 2.8, ws ) ) * ( 1.0 - smoothstep( 0.28, 0.5, abs( wr ) + 0.07 * max( ws, 0.0 ) ) );
	float side = smoothstep( -0.5, 0.0, ws ) * ( 1.0 - smoothstep( 2.0, 3.5, ws ) ) * smoothstep( 0.3, 0.5, abs( wr ) ) * ( 1.0 - smoothstep( 0.7, 1.1, abs( wr ) ) );
	float nearBody = step( abs( uBody.y - vP.y ), 3.0 );
	float wake = mix( 1.0, ( 1.0 - 0.92 * wedge ) * ( 1.0 + 0.45 * side ), nearBody );
	float a = snakes * windF * graze * vLayer * wake * fade * uSheetAlpha;
	if ( a < 0.003 ) discard;
	// Lit like the sand it lifted from: never darker than the slope under it (a thin-dust phase
	// seen side-on is), brighter only where the low sun shines through it toward the eye.
	float mu = dot( rd, uKeyDir );
	float ndl = max( dot( vN, uKeyDir ), 0.0 );
	float ph = max( mix( 0.28 + 0.9 * hg( mu, 0.70 ), 0.32, 0.3 ), 0.98 * ndl );
	vec3 amb = mix( uGroundAmb, uSkyAmb, 0.65 );
	vec3 alb = uSheetAlb * 1.08 * mix( 0.97, 1.06, s1 );
	vec3 col = alb * ( amb + uKeyCol * vSunVis * ph ) * 0.3183;
	vec3 ground = alb * ( amb + uKeyCol * vSunVis * max( ndl, max( uKeyDir.y, 0.0 ) ) ) * 0.3183;
	float cap = mix( 1.15, 1.6, smoothstep( 0.5, 1.0, mu ) * uDay ) * dkLum( ground );
	col *= min( 1.0, cap / max( dkLum( col ), 1e-6 ) );
	gl_FragColor = vec4( col, min( a, 0.92 ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/** Grid geometry: `n` x `n` cells, integer coordinates centred on 0, optional centre cut (cells). */
function gridGeo(n, cut) {
  const h = n / 2;
  const pos = new Float32Array((n + 1) * (n + 1) * 3);
  let k = 0;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      pos[k++] = i - h;
      pos[k++] = 0;
      pos[k++] = j - h;
    }
  const idx = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      if (cut > 0 && i - h >= -cut && i - h < cut && j - h >= -cut && j - h < cut) continue;
      const a = j * (n + 1) + i;
      // Counter-clockwise seen from above (front faces up).
      idx.push(a, a + n + 2, a + 1, a, a + n + 1, a + n + 2);
    }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.setAttribute('aShell', new THREE.InstancedBufferAttribute(new Float32Array(SHELLS.flat()), 2));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

/**
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 */
export function createSaltation(ctx, tier) {
  const { scene, camera } = ctx;
  const innerGrid = new THREE.Vector3(INNER_CELL, 0, 0);
  const outerGrid = new THREE.Vector3(3, 0, 0);
  const alpha = { value: 0 };
  const lift = { value: 1 };
  const alb = { value: new THREE.Color().fromArray(DUST_ALBEDO) };
  const dust = alb.value.clone();
  let albX = Infinity;
  let albZ = Infinity;
  const range = { value: new THREE.Vector2(100, 110) };
  const innerGeo = gridGeo(N, 0);
  let outerGeo = gridGeo(N, 6);
  const innerMat = makeLookMaterial({ name: 'sand-sheet-inner', vertexShader: VERT, fragmentShader: FRAG, uniforms: { uGrid: { value: innerGrid }, uSheetAlpha: alpha, uLift: lift, uRange: range, uInner: { value: 1 }, uSheetAlb: alb } });
  const outerMat = makeLookMaterial({ name: 'sand-sheet-outer', vertexShader: VERT, fragmentShader: FRAG, uniforms: { uGrid: { value: outerGrid }, uSheetAlpha: alpha, uLift: lift, uRange: range, uInner: { value: 0 }, uSheetAlb: alb } });
  const inner = new THREE.Mesh(innerGeo, innerMat);
  const outer = new THREE.Mesh(outerGeo, outerMat);
  for (const m of [inner, outer]) {
    m.frustumCulled = false;
    m.renderOrder = 9;
    m.visible = false;
    scene.add(m);
  }
  inner.name = 'sand-sheet';
  outer.name = 'sand-sheet-far';
  let shells = 1;
  function build(t) {
    tier = t;
    shells = t.sheetShells;
    const R = t.sheetRadius;
    outerGrid.x = (R * 1.08 * 2) / N;
    // Centre cut must lie inside the cross-fade start (26 m) as a square.
    const cut = Math.max(0, Math.floor(18 / outerGrid.x));
    outer.geometry.dispose();
    outerGeo = gridGeo(N, cut);
    outer.geometry = outerGeo;
    range.value.set(R * 0.72, R);
    innerGeo.instanceCount = shells;
    outerGeo.instanceCount = shells;
  }
  build(tier);
  return {
    setTier: build,
    /** @param {{ visible: boolean, alpha: number, lift?: number }} s */
    update(s) {
      const on = s.visible && shells > 0 && s.alpha > 0.002;
      inner.visible = on;
      outer.visible = on;
      if (!on) return;
      alpha.value = s.alpha;
      lift.value = s.lift ?? 1;
      const cx = camera.position.x;
      const cz = camera.position.z;
      if (Math.abs(cx - albX) + Math.abs(cz - albZ) > 8) {
        albX = cx;
        albZ = cz;
        groundSandAt(cx, cz, dust, alb.value);
      }
      innerGrid.y = Math.floor(cx / innerGrid.x) * innerGrid.x;
      innerGrid.z = Math.floor(cz / innerGrid.x) * innerGrid.x;
      outerGrid.y = Math.floor(cx / outerGrid.x) * outerGrid.x;
      outerGrid.z = Math.floor(cz / outerGrid.x) * outerGrid.x;
    },
    dispose() {
      scene.remove(inner, outer);
      innerGeo.dispose();
      outerGeo.dispose();
      innerMat.dispose();
      outerMat.dispose();
    },
  };
}
