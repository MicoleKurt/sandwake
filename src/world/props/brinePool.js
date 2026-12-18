/**
 * Saltglass brine pools, realism pass (docs/specs/scenery-realism.md P7). Same sites and
 * radii as scatter.js's planBrinePools(); scatter.js's buildBrinePools() delegates here.
 *  - irregular outline (radius noise, +-25%);
 *  - a stepped crust rim, 3-8 cm high, in the salt rock material;
 *  - water with a milky turquoise-grey body that is pale in the shallows by the rim and
 *    deeper toward the middle, a Fresnel sky reflection and a sun glint;
 *  - salt rafts floating at the edge.
 * Under 2 k triangles in total for eight pools.
 * @module world/props/brinePool
 */
import * as THREE from 'three';
import { PALETTE } from '../rockMaterial.js';
import { fogUniforms } from '../sky.js';

const TAU = Math.PI * 2;

const VERT = /* glsl */ `
attribute float aEdge;
varying float vEdge;
varying vec3 vWPos;
#include <fog_pars_vertex>
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vWPos = wp.xyz;
	vEdge = aEdge;
	vec4 mvPosition = viewMatrix * wp;
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}
`;
const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHorizon;
uniform float uTime;
varying float vEdge;
varying vec3 vWPos;
#include <fog_pars_fragment>
float bpH( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
float bpN( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( bpH( i ), bpH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( bpH( i + vec2( 0.0, 1.0 ) ), bpH( i + 1.0 ), u.x ), u.y );
}
void main() {
	vec2 p = vWPos.xz;
	// Dense brine: barely moving, a slow shimmer.
	float t = uTime * 0.05;
	vec2 slope = 0.012 * vec2( bpN( p * 1.7 + t ) - 0.5, bpN( p * 1.7 + 7.3 - t ) - 0.5 ) + 0.006 * vec2( bpN( p * 6.0 - t ) - 0.5, bpN( p * 6.0 + 3.1 ) - 0.5 );
	vec3 n = normalize( vec3( slope.x, 1.0, slope.y ) );
	vec3 V = normalize( cameraPosition - vWPos );
	vec3 R = reflect( -V, n );
	R.y = abs( R.y );
	float F = 0.02 + 0.98 * pow( 1.0 - max( dot( n, V ), 0.0 ), 5.0 );
	float day = smoothstep( -0.12, 0.2, uSunDir.y );
	vec3 zen = uHorizon * vec3( 0.55, 0.75, 1.25 );
	vec3 sky = mix( uHorizon, zen, pow( clamp( R.y, 0.0, 1.0 ), 0.5 ) );
	// Body: milky turquoise-grey, pale over the crust shelf by the rim, deeper inside.
	float depth = vEdge;
	vec3 shallow = vec3( 0.62, 0.7, 0.66 );
	vec3 deep = vec3( 0.16, 0.3, 0.3 );
	vec3 body = mix( shallow, deep, smoothstep( 0.05, 0.8, depth ) ) * ( 0.94 + 0.1 * bpN( p * 0.9 ) );
	vec3 light = uSunColor * max( uSunDir.y, 0.0 ) * 0.32 + uHorizon * 0.45;
	vec3 col = body * light * ( 1.0 - F ) + sky * F;
	col += uSunColor * pow( max( dot( R, uSunDir ), 0.0 ), 400.0 ) * 2.0 * day;
	// Thin pale salt line on the water at the rim.
	col = mix( col, vec3( 0.9, 0.9, 0.86 ) * light * 1.2, ( 1.0 - smoothstep( 0.0, 0.06, depth ) ) * 0.7 );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

function hash(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * @param {{x: number, z: number, r: number, y: number}[]} pools
 * @param {THREE.Material} saltMat rock material in salt mode
 * @param {{sunDir: THREE.Vector3, sunColor: THREE.Color, fogColor: THREE.Color}} world ctx.world
 * @returns {{group: THREE.Group, update: (t: number) => void, dispose: () => void}}
 */
export function buildBrinePoolsLook(pools, saltMat, world) {
  const group = new THREE.Group();
  group.name = 'brine-pools';
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  Object.assign(uniforms, fogUniforms(), {
    uSunDir: { value: world.sunDir ?? new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: world.sunColor ?? new THREE.Color(1, 1, 1) },
    uHorizon: { value: world.fogColor ?? new THREE.Color(0.7, 0.75, 0.8) },
    uTime: { value: 0 },
  });
  const water = new THREE.ShaderMaterial({ name: 'sandwake-brine', uniforms, vertexShader: VERT, fragmentShader: FRAG, fog: true });
  const geos = [];
  const A = 56;
  for (let pi = 0; pi < pools.length; pi++) {
    const p = pools[pi];
    // Irregular outline: three harmonics, +-25% at most.
    const ph = [hash(pi, 1) * TAU, hash(pi, 2) * TAU, hash(pi, 3) * TAU];
    const rad = (a) => p.r * (1 + 0.13 * Math.sin(2 * a + ph[0]) + 0.08 * Math.sin(3 * a + ph[1]) + 0.04 * Math.sin(7 * a + ph[2]));
    // Water: centre fan with two inner rings (edge factor for the shallow tint).
    const wp = [p.x, p.y - 0.005, p.z];
    const we = [1];
    const rings = [0.92, 0.6, 0.28];
    const fr = [0.0, 0.35, 0.75];
    for (let j = 0; j < rings.length; j++) {
      for (let k = 0; k < A; k++) {
        const a = (k / A) * TAU;
        const r = rad(a) * (j === 0 ? 1.0 : rings[j]);
        wp.push(p.x + Math.cos(a) * r, p.y - 0.005, p.z + Math.sin(a) * r);
        we.push(fr[j]);
      }
    }
    const wi = [];
    for (let j = 0; j < rings.length - 1; j++) {
      for (let k = 0; k < A; k++) {
        const a = 1 + j * A + k;
        const b = 1 + j * A + ((k + 1) % A);
        const c = 1 + (j + 1) * A + k;
        const d = 1 + (j + 1) * A + ((k + 1) % A);
        wi.push(a, c, b, b, c, d);
      }
    }
    const last = 1 + (rings.length - 1) * A;
    for (let k = 0; k < A; k++) wi.push(0, last + ((k + 1) % A), last + k);
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3));
    wg.setAttribute('aEdge', new THREE.Float32BufferAttribute(we, 1));
    wg.setIndex(wi);
    wg.computeVertexNormals();
    const wm = new THREE.Mesh(wg, water);
    wm.receiveShadow = true;
    group.add(wm);
    geos.push(wg);
    // Stepped crust rim: profile across the edge (offset from the outline, height).
    const prof = [
      [-0.12, -0.03],
      [-0.02, 0.05],
      [0.1, 0.065],
      [0.22, 0.06],
      [0.27, 0.035],
      [0.5, 0.03],
      [0.62, 0.0],
      [0.8, -0.04],
    ];
    const rp = [];
    const ri = [];
    const rao = [];
    const rrk = [];
    for (let k = 0; k <= A; k++) {
      const a = (k / A) * TAU;
      const r0 = rad(a);
      const wob = 0.03 * Math.sin(a * 11 + ph[1]) + 0.02 * Math.sin(a * 23 + ph[2]);
      for (let q = 0; q < prof.length; q++) {
        const [dr, h] = prof[q];
        const r = r0 + dr * (1 + 0.6 * hash(k % A, q)) + wob;
        rp.push(p.x + Math.cos(a) * r, p.y + h + 0.01 * (hash(q, k % A) - 0.5), p.z + Math.sin(a) * r);
        rao.push(q === 0 ? 0.3 : 0.1, 0.3, 1, 0.2);
        rrk.push(PALETTE.salt, p.y, 0.3, 0);
      }
    }
    const P = prof.length;
    for (let k = 0; k < A; k++) {
      for (let q = 0; q < P - 1; q++) {
        const a = k * P + q;
        const b = (k + 1) * P + q;
        ri.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3));
    rg.setAttribute('aRockAO', new THREE.Float32BufferAttribute(rao, 4));
    rg.setAttribute('aRock', new THREE.Float32BufferAttribute(rrk, 4));
    rg.setIndex(ri);
    rg.computeVertexNormals();
    // Up-facing (the profile winds outward).
    const nn = rg.attributes.normal;
    if (nn.getY(1) < 0) {
      const ix = rg.index.array;
      for (let i = 0; i < ix.length; i += 3) {
        const t = ix[i + 1];
        ix[i + 1] = ix[i + 2];
        ix[i + 2] = t;
      }
      rg.computeVertexNormals();
    }
    const rm = new THREE.Mesh(rg, saltMat);
    rm.receiveShadow = true;
    group.add(rm);
    geos.push(rg);
    // Salt rafts: thin irregular plates floating along the edge.
    const rafts = [];
    const nr = 5 + Math.floor(hash(pi, 9) * 5);
    for (let i = 0; i < nr; i++) {
      const a = hash(pi, 20 + i) * TAU;
      const r = rad(a) * (0.72 + 0.2 * hash(pi, 40 + i));
      const s = 0.12 + 0.3 * hash(pi, 60 + i);
      const g = new THREE.CircleGeometry(s, 6 + (i % 3)).rotateX(-Math.PI / 2);
      const gp = g.attributes.position;
      for (let v = 1; v < gp.count; v++) {
        const k = 0.6 + 0.5 * hash(i, v);
        gp.setXYZ(v, gp.getX(v) * k, 0, gp.getZ(v) * k * 0.7);
      }
      g.rotateY(hash(pi, 80 + i) * TAU).translate(p.x + Math.cos(a) * r, p.y + 0.004, p.z + Math.sin(a) * r);
      const n = gp.count;
      g.setAttribute('aRockAO', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, j) => [0.05, 0.2, 1, 0.1][j % 4]), 4));
      g.setAttribute('aRock', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, j) => [PALETTE.salt, p.y, 0.05, 0][j % 4]), 4));
      g.deleteAttribute('uv');
      rafts.push(g);
    }
    if (rafts.length) {
      const merged = new THREE.BufferGeometry();
      // Simple merge (same attributes).
      let nv = 0;
      let ni = 0;
      for (const g of rafts) {
        nv += g.attributes.position.count;
        ni += g.index.count;
      }
      const pos = new Float32Array(nv * 3);
      const nor = new Float32Array(nv * 3);
      const ao = new Float32Array(nv * 4);
      const rk = new Float32Array(nv * 4);
      const idx = new Uint32Array(ni);
      let ov = 0;
      let oi = 0;
      for (const g of rafts) {
        pos.set(g.attributes.position.array, ov * 3);
        nor.set(g.attributes.normal.array, ov * 3);
        ao.set(g.attributes.aRockAO.array, ov * 4);
        rk.set(g.attributes.aRock.array, ov * 4);
        const gi = g.index.array;
        for (let i = 0; i < gi.length; i++) idx[oi + i] = gi[i] + ov;
        ov += g.attributes.position.count;
        oi += gi.length;
        g.dispose();
      }
      merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      merged.setAttribute('aRockAO', new THREE.BufferAttribute(ao, 4));
      merged.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
      merged.setIndex(new THREE.BufferAttribute(idx, 1));
      const m = new THREE.Mesh(merged, saltMat);
      m.receiveShadow = true;
      group.add(m);
      geos.push(merged);
    }
  }
  return {
    group,
    update(t) {
      uniforms.uTime.value = t % 1000;
    },
    dispose() {
      for (const g of geos) g.dispose();
      water.dispose();
    },
  };
}
