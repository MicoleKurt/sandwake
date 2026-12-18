/**
 * Sand in the air near the camera (spec item 5): lens specks (grains within 6 m, in every view
 * direction) and streak ribbons (3 to 10 m long, 2 cm thick, 0.2 to 3 m above the ground within
 * 40 m). Both are stateless: positions are a seed plus a CPU-integrated flow phase wrapped in a
 * camera-centred box, faded at the box edge, so nothing pops. Ribbons fade by their projected
 * length on screen, so looking along the wind they shorten and vanish instead of bursting from a
 * point; anything thinner than a pixel is clamped to one pixel with its alpha lowered to match.
 * @module world/weatherLook/grains
 */
import * as THREE from 'three';
import { makeLookMaterial } from './dustKit.js';
import { TIER_MAX } from './tiers.js';

const VERT = /* glsl */ `
attribute vec4 aSeed;    // xz in the box (0..1), speed class (0..1), tint
attribute vec3 aShape;   // length m, width m, height above ground m
uniform float uBox;
uniform float uPxScale;  // metres per pixel at 1 m
uniform vec2 uView;      // viewport px
uniform float uAlpha;
uniform float uRibbon;   // 1 ribbons (ground-relative, length fade), 0 specks
uniform float uRange;
varying float vAlpha;
varying vec2 vUv;
varying vec3 vP;
varying float vTint;
#include <fog_pars_vertex>
void main() {
	float k = uRibbon > 0.5 ? 1.0 : 0.75 + 0.25 * floor( aSeed.z * 2.999 );
	vec2 rel = mod( aSeed.xy * uBox + uFlowRib * k - cameraPosition.xz, uBox ) - 0.5 * uBox;
	vec2 xz = cameraPosition.xz + rel;
	float base = uRibbon > 0.5 ? groundH( xz ) : max( groundH( xz ), cameraPosition.y - 3.0 );
	float y = base + aShape.z + 0.06 * sin( uLookTime * ( 1.3 + aSeed.z ) + aSeed.x * 40.0 );
	vec3 head = vec3( xz.x, y, xz.y );
	vec3 dir = normalize( vec3( uWindDir.x, -0.03, uWindDir.y ) );
	vec3 tail = head - dir * aShape.x * k;
	vec4 mvHead = viewMatrix * vec4( head, 1.0 );
	vec4 mvTail = viewMatrix * vec4( tail, 1.0 );
	vec3 along = mvHead.xyz - mvTail.xyz;
	vec4 mvPosition = mix( mvTail, mvHead, position.x );
	vec3 side = normalize( cross( along, mvPosition.xyz ) + 1e-5 );
	float dist = max( -mvPosition.z, 0.05 );
	float px = uPxScale * dist;
	float w = max( aShape.y, px );
	mvPosition.xyz += side * position.y * w;
	gl_Position = projectionMatrix * mvPosition;
	// Projected length in pixels (ribbons fade when seen end-on).
	vec4 ch = projectionMatrix * mvHead;
	vec4 ct = projectionMatrix * mvTail;
	vec2 sh = ch.xy / max( ch.w, 0.05 );
	vec2 st = ct.xy / max( ct.w, 0.05 );
	float lenPx = length( ( sh - st ) * 0.5 * uView );
	float lenFade = uRibbon > 0.5 ? smoothstep( 8.0, 40.0, lenPx ) : smoothstep( 2.0, 6.0, lenPx );
	vec2 edge = abs( rel ) / ( 0.5 * uBox );
	float boxFade = 1.0 - smoothstep( 0.6, 1.0, max( edge.x, edge.y ) );
	float vl = length( head - cameraPosition );
	float camFade = smoothstep( 0.6, 1.6, vl ) * ( 1.0 - smoothstep( uRange * 0.75, uRange, vl ) );
	vAlpha = uAlpha * boxFade * camFade * lenFade * ( aShape.y / w ) * ( 0.25 + 0.75 * aSeed.w * aSeed.w ) * step( 0.0, mvHead.w ) * groundOk( xz );
	vTint = aSeed.w;
	vUv = position.xy;
	vP = head;
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
varying float vAlpha;
varying vec2 vUv;
varying vec3 vP;
varying float vTint;
#include <fog_pars_fragment>
void main() {
	float across = 1.0 - vUv.y * vUv.y;
	float along = sin( 3.14159 * vUv.x );
	float a = vAlpha * across * along;
	if ( a < 0.002 ) discard;
	vec3 rd = normalize( vP - cameraPosition );
	vec3 col = dustLit( uDustAlb * mix( 0.85, 1.12, vTint ), rd, 1.0, 0.2 );
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

function makeSet(n, rand, shape) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seed = new Float32Array(n * 4);
  const sh = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    seed[i * 4] = rand();
    seed[i * 4 + 1] = rand();
    seed[i * 4 + 2] = rand();
    seed[i * 4 + 3] = rand();
    shape(sh, i * 3);
  }
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  g.setAttribute('aShape', new THREE.InstancedBufferAttribute(sh, 3));
  g.instanceCount = 0;
  return g;
}

/**
 * @param {any} ctx
 * @param {import('./tiers.js').WeatherTier} tier
 * @param {() => number} rand
 */
export function createGrains(ctx, tier, rand) {
  const { scene, camera, renderer } = ctx;
  const specGeo = makeSet(TIER_MAX.specks, rand, (a, k) => {
    a[k] = 0.3 + 0.5 * rand();
    a[k + 1] = 0.003 + 0.004 * rand();
    a[k + 2] = 0.05 + 4 * rand() * rand();
  });
  const ribGeo = makeSet(TIER_MAX.ribbons, rand, (a, k) => {
    a[k] = 3 + 7 * rand();
    a[k + 1] = 0.012 + 0.012 * rand();
    a[k + 2] = 0.2 + 2.8 * rand() * rand();
  });
  const view = new THREE.Vector2(1600, 900);
  const pxScale = { value: 0.001 };
  const specU = { uBox: { value: 12 }, uPxScale: pxScale, uView: { value: view }, uAlpha: { value: 0 }, uRibbon: { value: 0 }, uRange: { value: 6 } };
  const ribU = { uBox: { value: 80 }, uPxScale: pxScale, uView: { value: view }, uAlpha: { value: 0 }, uRibbon: { value: 1 }, uRange: { value: 40 } };
  const specMat = makeLookMaterial({ name: 'storm-specks', vertexShader: VERT, fragmentShader: FRAG, uniforms: specU });
  const ribMat = makeLookMaterial({ name: 'storm-ribbons', vertexShader: VERT, fragmentShader: FRAG, uniforms: ribU });
  const specks = new THREE.Mesh(specGeo, specMat);
  const ribbons = new THREE.Mesh(ribGeo, ribMat);
  specks.renderOrder = 12;
  ribbons.renderOrder = 11;
  specks.name = 'storm-specks';
  ribbons.name = 'storm-ribbons';
  for (const m of [specks, ribbons]) {
    m.frustumCulled = false;
    m.visible = false;
    scene.add(m);
  }
  function build(t) {
    specGeo.instanceCount = t.specks;
    ribGeo.instanceCount = t.ribbons;
  }
  build(tier);
  return {
    setTier: build,
    /** @param {{ storm: number, activity: number }} s */
    update(s) {
      renderer.getSize(view);
      pxScale.value = 2 / (camera.projectionMatrix.elements[5] * Math.max(1, view.y));
      specU.uAlpha.value = 0.25 * Math.min(1, s.storm * 1.4);
      // Ribbons run in a storm and, thinner, in a strong calm wind.
      ribU.uAlpha.value = Math.max(0.2 * Math.min(1, s.storm * 1.3), 0.08 * s.activity);
      specks.visible = specU.uAlpha.value > 0.003;
      ribbons.visible = ribU.uAlpha.value > 0.003;
    },
    dispose() {
      scene.remove(specks, ribbons);
      specGeo.dispose();
      ribGeo.dispose();
      specMat.dispose();
      ribMat.dispose();
    },
  };
}
