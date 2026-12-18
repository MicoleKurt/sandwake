/**
 * Shadows thrown by the beacon light at night (spec beacon-realism B8): the light sits on the
 * shaft axis a few metres up, so every kerb block and fallen block casts a short fan straight
 * away from the spire, and the Caller casts one too. The point light has no shadow map (it would
 * cost six extra passes), so these are multiply-blended quads laid on the ground: one draw for
 * the court fans per spire, one for the Caller. Their strength follows the light.
 * @module world/beaconLook/courtShadow
 */
import * as THREE from 'three';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Fan quads for a set of casters (world-aligned local frame round the spire base).
 * Each caster: centre (x, z), height h above the ground, length along the tangent, depth.
 * @param {Array<{x: number, z: number, h: number, len: number, depth?: number}>} casters
 * @param {(x: number, z: number) => number} G ground height relative to the base
 * @param {number} lightY light height above the base, m
 * @returns {THREE.BufferGeometry}
 */
export function buildFanGeometry(casters, G, lightY) {
  const pos = [];
  const fan = [];
  const idx = [];
  for (const c of casters) {
    const r = Math.hypot(c.x, c.z);
    if (r < 0.5) continue;
    const ox = c.x / r, oz = c.z / r;
    const tx = -oz, tz = ox;
    const rd = r + (c.depth ?? 0.5) / 2;
    // Shadow length from similar triangles (the light is a short line, so cap it).
    const L = Math.min(6, (c.h * rd) / Math.max(0.6, lightY - c.h));
    const hw0 = c.len / 2;
    const hw1 = hw0 * (1 + L / Math.max(1, rd)) + 0.25 + 0.12 * L;
    const rows = 4;
    const base = pos.length / 3;
    for (let j = 0; j <= rows; j++) {
      const f = j / rows;
      const rr = rd - 0.05 + L * f;
      const hw = hw0 + (hw1 - hw0) * f;
      for (const s of [-1, 0, 1]) {
        const x = ox * rr + tx * hw * s;
        const z = oz * rr + tz * hw * s;
        pos.push(x, G(x, z) + 0.13 + 0.03 * f, z);
        fan.push(s, f);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < 2; i++) {
        const a = base + j * 3 + i;
        idx.push(a, a + 1, a + 4, a, a + 4, a + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFan', new THREE.Float32BufferAttribute(fan, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

const FAN_VERT = /* glsl */ `
attribute vec2 aFan;
varying vec2 vFan;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
	vFan = aFan;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	#include <logdepthbuf_vertex>
}
`;

const FAN_FRAG = /* glsl */ `
uniform float uK;
varying vec2 vFan;
#include <logdepthbuf_pars_fragment>
void main() {
	#include <logdepthbuf_fragment>
	// Dark at the block, softening and widening into penumbra with distance.
	float across = 1.0 - smoothstep( 0.45 - 0.25 * vFan.y, 1.0, abs( vFan.x ) );
	float along = ( 1.0 - smoothstep( 0.55, 1.0, vFan.y ) ) * smoothstep( 0.0, 0.06, vFan.y );
	float a = across * along * ( 1.0 - 0.45 * vFan.y ) * uK;
	gl_FragColor = vec4( vec3( 1.0 - 0.72 * a ), 1.0 );
}
`;

/**
 * Multiply-blended shadow material (premultiplied alpha, as three's MultiplyBlending needs).
 * @returns {THREE.ShaderMaterial & { uniforms: { uK: { value: number } } }}
 */
export function createFanMaterial() {
  return /** @type {any} */ (new THREE.ShaderMaterial({
    name: 'sandwake-beacon-fan-shadow',
    uniforms: { uK: { value: 0 } },
    vertexShader: FAN_VERT,
    fragmentShader: FAN_FRAG,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.MultiplyBlending,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    fog: false,
  }));
}

/**
 * The Caller's shadow from the beacon light: a soft quad from the feet straight away from the
 * spire axis (unit square, x across -1..1, y along 0..1; placed each frame).
 * @returns {THREE.BufferGeometry}
 */
export function buildCallerShadowGeometry() {
  const pos = [];
  const fan = [];
  const idx = [];
  const rows = 6;
  for (let j = 0; j <= rows; j++) {
    const f = j / rows;
    for (const s of [-1, 0, 1]) {
      pos.push(s, 0, f);
      fan.push(s, f);
    }
  }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < 2; i++) {
      const a = j * 3 + i;
      idx.push(a, a + 1, a + 4, a, a + 4, a + 3);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFan', new THREE.Float32BufferAttribute(fan, 2));
  g.setIndex(idx);
  return g;
}

const CALLER_VERT = /* glsl */ `
attribute vec2 aFan;
uniform vec3 uFoot;
uniform vec2 uDir;
uniform float uLen;
uniform float uWide;
varying vec2 vFan;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
	vFan = aFan;
	vec2 side = vec2( -uDir.y, uDir.x );
	float w = uWide * ( 0.55 + 0.45 * sin( 3.14159 * min( 1.0, aFan.y * 1.15 + 0.12 ) ) ) * ( 1.0 + 0.6 * aFan.y );
	vec3 p = uFoot + vec3( uDir.x, 0.0, uDir.y ) * ( aFan.y * uLen - 0.12 ) + vec3( side.x, 0.0, side.y ) * aFan.x * w;
	p.y += 0.1;
	gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
	#include <logdepthbuf_vertex>
}
`;

const CALLER_FRAG = /* glsl */ `
uniform float uK;
varying vec2 vFan;
#include <logdepthbuf_pars_fragment>
void main() {
	#include <logdepthbuf_fragment>
	float across = 1.0 - smoothstep( 0.35 + 0.3 * vFan.y, 1.0, abs( vFan.x ) );
	float along = smoothstep( 0.0, 0.08, vFan.y ) * ( 1.0 - smoothstep( 0.6, 1.0, vFan.y ) );
	float a = across * along * ( 1.0 - 0.5 * vFan.y ) * uK;
	gl_FragColor = vec4( vec3( 1.0 - 0.75 * a ), 1.0 );
}
`;

/** @returns {THREE.ShaderMaterial & { uniforms: any }} */
export function createCallerShadowMaterial() {
  return /** @type {any} */ (new THREE.ShaderMaterial({
    name: 'sandwake-beacon-caller-shadow',
    uniforms: {
      uK: { value: 0 },
      uFoot: { value: new THREE.Vector3() },
      uDir: { value: new THREE.Vector2(1, 0) },
      uLen: { value: 1 },
      uWide: { value: 0.32 },
    },
    vertexShader: CALLER_VERT,
    fragmentShader: CALLER_FRAG,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.MultiplyBlending,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    fog: false,
  }));
}

/**
 * Strength of a beacon-light shadow: how much of the light at a point the shadow removes,
 * against the moonlight there (0..1).
 * @param {number} intensity light intensity, cd
 * @param {number} dist metres from the light
 * @param {number} night 0..1
 * @returns {number}
 */
export function shadowStrength(intensity, dist, night) {
  const E = intensity / Math.max(1, dist * dist);
  return clamp01(E / (E + 0.08)) * clamp01(night * 1.5);
}
