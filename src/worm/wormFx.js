/**
 * Waker sand effects (WP1 spec section 7, sized to the 420 m worm by waker-scale.md): wake
 * displacement on the terrain (a bow swell about 30 m across and 4 m high, troughs beside the
 * neck, berms along the flanks), bow wave, flank spray, sand pouring off the back as it
 * surfaces, a dust plume rising to about 60 m at cruise and far higher at surge, breach and
 * rear, a travelling dust front on approach, breach and landing bursts, collision dust, the
 * ploughed furrow (`wormFurrow.js`), and the far shadow ribbon that carries the body's
 * shadow beyond the sun's cascades. Dust spawned in a dune's shadow is dark
 * (`farShadow.sampleAt`).
 *
 * Own GPU layers keep the big effects looking volumetric: `puffs` (lit, noise-eroded dust
 * billboards with per-puff opacity self-shadow toward the sun, sorted back to front) and
 * `grains` (velocity-stretched sand streaks, and wide noise-eroded sheets for pouring sand).
 * Small flank spray also goes through the shared particle system (`ctx.systems.particles`)
 * with types registered here.
 *
 * `update(dt, t, src)` is driven by `wormSystem` with the frame's spine (simulation layout,
 * world space) and state; bursts also fire from `worm:breach:*` and `worm:collide` events.
 * @module worm/wormFx
 */
import * as THREE from 'three';
import { fogUniforms } from '../world/sky.js';
import { SPINE_NODES, SPINE_DS, presetOf } from './wormMaterial.js';
import { WORM, SCALE, speed01 as simSpeed01 } from './wormSim.js';
import { createFurrow } from './wormFurrow.js';
import { DEFAULT_RINGS } from './wormMesh.js';
import { groundSandAt } from '../world/terrainLook/propLook.js';

export { groundSandAt };

const HK = SCALE.HEAD_K;
const LK = SCALE.LEN_K;
const RK = SCALE.RAD_K;
/** Speed thresholds authored for the old 28 m/s cruise. */
const VK = WORM.V_CRUISE / 28;

const ROW = SPINE_NODES * 4;
/** Lip spill: grains per second at High for all four lobes (k = 1), rim points per lobe. */
export const LIP_SPILL = 380;
/** Lip spill dust: curtains per second for all four lobes at k = 1, trailing below the rims. */
export const LIP_DUST = 7;
const RIM_POINTS = 5;

/**
 * Own-layer capacities per preset (Waker share of the particle budget). Steady emitters may
 * fill at most `STEADY_SHARE` of the puff pool; the rest is headroom for bursts.
 */
export const FX_CAPACITY = {
  low: { puffs: 160, grains: 700 },
  medium: { puffs: 320, grains: 1400 },
  high: { puffs: 480, grains: 2200 },
  ultra: { puffs: 640, grains: 2600 },
};
/** Fraction of the puff pool steady emitters (bow, flank, plume, rear) may use. */
export const STEADY_SHARE = 0.6;

/**
 * Wake stations: arc lengths of the berm points along the body (wake points 3..15). Point 0
 * is the bow swell, points 1 and 2 the troughs beside the neck.
 */
export const WAKE_S = Array.from({ length: 13 }, (_, k) => 15 + 28 * k);
/** Bow swell size (waker-scale: about 30 m radius and 4 m high at cruise). */
export const BOW = Object.freeze({ RADIUS: 30, HEIGHT: 4, AHEAD: 16 });
/** Troughs beside the neck: arc position, clearance outside the flank, depth, radius. */
export const TROUGH = Object.freeze({ S: 46, OUT: 15, DEPTH: 1.4, RADIUS: 16 });

/** smoothstep */
export function sstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** speed01 = smoothstep(V_MIN, V_SURGE, v) (WP1 shorthand; the simulation's). */
export function speed01(v) {
  return simSpeed01(v);
}

/**
 * Lateral half-width where the body's elliptical cross-section meets the sand plane.
 * @param {number} R body radius
 * @param {number} dy sand height minus body centre height
 * @returns {number} metres from the centreline, 0 when the sand is above or below the body
 */
export function sandLineHalfWidth(R, dy) {
  const k = dy / (0.94 * R);
  if (k <= -1 || k >= 1) return 0;
  return 1.06 * R * Math.sqrt(1 - k * k);
}

/** Gaussian falloff of one wake point at the flank (|d| = 1.06 R) for radius 1.7 R. */
export const FLANK_FALLOFF = Math.exp((-2 * 1.06 * 1.06) / (1.7 * 1.7));

/**
 * Wake point for one body station (Gaussian-bulge form of WP1 7.1): an exposed, moving body
 * throws a berm that shows beyond its flanks; a buried one pushes a swell. One station lifts
 * the flank sand line by `berm` (at most 0.063 R, 1.2 m on the trunk), and with stations
 * 28 m apart the sum stays near that, so the body does not sink into its own bulge. A buried
 * station's mound is 0.21 R (4 m on the trunk: the travelling swell seen on approach).
 * @param {number} R body radius at the station
 * @param {number} e emergence at the station
 * @param {number} v speed m/s
 * @returns {{radius: number, strength: number, berm: number, mound: number}}
 */
export function wakeShape(R, e, v) {
  const berm = 0.063 * R * sstep(2, 40 * VK, v) * sstep(-0.1, 0.3, e);
  const mound = 0.21 * R * (1 - sstep(0.05, 0.3, e)) * sstep(1, 6, v);
  const bermStrength = berm / FLANK_FALLOFF;
  const strength = Math.max(bermStrength, mound);
  const radius = mound > bermStrength ? 1.3 * R : 1.7 * R;
  return { radius, strength, berm, mound };
}

/**
 * Bow swell pushed ahead of the head: about 30 m radius and 4 m high at cruise, more at surge,
 * a little more while buried (the approach swell).
 * @param {number} v speed m/s
 * @param {number} e emergence at the head
 * @returns {{radius: number, strength: number}}
 */
export function bowSwell(v, e) {
  const k = sstep(3, WORM.V_CRUISE, v);
  const buried = 1 - sstep(0.2, 0.6, e);
  return {
    radius: BOW.RADIUS * (0.8 + 0.2 * k + 0.15 * sstep(WORM.V_CRUISE, WORM.V_SURGE, v)),
    strength: BOW.HEIGHT * k * (0.8 + 0.25 * buried) + 0.8 * sstep(WORM.V_CRUISE, WORM.V_SURGE, v),
  };
}

// Module-level copy of the last wake points (x, z, radius, strength) for wakeHeightAt.
const wakeState = new Float32Array(16 * 4);

/**
 * JS twin of the terrain wake bulge: extra sand height at (x, z) from the current Waker
 * wake points (foundation shader formula, sum of Gaussians).
 * @param {number} x @param {number} z
 */
export function wakeHeightAt(x, z) {
  let h = 0;
  for (let i = 0; i < 16; i++) {
    const r = wakeState[i * 4 + 2];
    if (r <= 0) continue;
    const dx = x - wakeState[i * 4];
    const dz = z - wakeState[i * 4 + 1];
    h += Math.exp((-2 * (dx * dx + dz * dz)) / (r * r)) * wakeState[i * 4 + 3];
  }
  return h;
}

/**
 * Write wake points straight into the module state (tests and tools; the effects system
 * writes them itself every frame).
 * @param {ArrayLike<number>} pts  up to 16 x (x, z, radius, strength)
 */
export function setWakeState(pts) {
  wakeState.fill(0);
  for (let i = 0; i < Math.min(64, pts.length); i++) wakeState[i] = pts[i];
}

// ---------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------

const PUFF_VERT = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iCol;
attribute vec4 iMisc;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vMisc;
varying vec3 vWorld;
varying float vSize;
varying float vAsp;
#include <fog_pars_vertex>
void main() {
	// iMisc.y packs the age (fraction) and the height ratio (whole part / 16). A flat puff lies
	// along the ground and stays level; the noise inside it turns, not the quad.
	float asp = floor( iMisc.y ) / 16.0;
	vec3 up = normalize( mix( vec3( 0.0, 1.0, 0.0 ), uCamUp, max( asp, uCamUp.y < 0.4 ? 1.0 : 0.3 ) ) );
	vec3 world = iPos.xyz + ( uCamRight * position.x + up * position.y * asp ) * iPos.w;
	vec4 mvPosition = viewMatrix * vec4( world, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy + 0.5;
	vCol = iCol;
	vMisc = vec4( iMisc.x, fract( iMisc.y ), iMisc.zw );
	vAsp = asp;
	vWorld = world;
	vSize = iPos.w;
	#include <fog_vertex>
}
`;

// Lighting: albedo is the lit sand's own colour. The sun term keeps >= 0.75 in dense cores
// (multiplied by the per-puff self-shadow, which the CPU floors at 0.6 on the sun side), and
// the ambient is tinted by the warm bounce off the sand for every normal, so a sunlit sand
// cloud sits within ~15% of the sand it came from instead of going grey-blue.
const PUFF_FRAG = /* glsl */ `
uniform sampler2D tNoise;
uniform vec3 uSunCol;
uniform vec3 uSunDir;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vMisc;
varying vec3 vWorld;
varying float vSize;
varying float vAsp;
#include <fog_pars_fragment>
void main() {
	vec2 p = vUv * 2.0 - 1.0;
	float r = length( p );
	if ( r > 1.0 ) discard;
	float seed = fract( vMisc.x * 7.31 );
	float age = vMisc.y;
	// Two octaves drifting against each other so the lobes roll as the puff ages.
	float cr = cos( vMisc.x ), sr = sin( vMisc.x );
	vec2 q = mat2( cr, sr, - sr, cr ) * vec2( p.x, p.y * vAsp );
	vec4 n1 = texture( tNoise, q * 0.36 + vec2( seed, seed * 1.7 ) + vec2( 0.0, age * 0.12 ) );
	vec4 n2 = texture( tNoise, q * 0.95 + vec2( seed * 2.3, 0.37 ) - vec2( age * 0.2, 0.0 ) );
	float n = n1.r * 0.6 + n2.g * 0.4;
	float shape = 1.0 - smoothstep( 0.0, 1.0, r + ( n - 0.5 ) * 1.25 );
	shape *= 1.0 - smoothstep( 0.8, 1.0, r );
	float erode = pow( age, 1.4 ) * 0.6;
	float dens = smoothstep( erode, erode + 0.7, shape * ( 0.4 + 0.85 * n ) );
	// Volume normal: sphere bumped by the noise gradient so the lobes catch the sun.
	vec2 g = vec2( n2.g - n1.r, n1.g - n2.r ) * 1.1;
	vec3 nv = normalize( vec3( p * 0.9 + g, sqrt( max( 0.05, 1.0 - r * r ) ) ) );
	vec3 back = normalize( cross( uCamRight, uCamUp ) );
	vec3 nw = normalize( uCamRight * nv.x + uCamUp * nv.y + back * nv.z );
	float wrapL = clamp( dot( nw, uSunDir ) * 0.5 + 0.5, 0.0, 1.0 );
	vec3 view = normalize( vWorld - cameraPosition );
	float mu = dot( view, uSunDir );
	float hg = ( 1.0 - 0.36 ) / ( 12.566 * pow( 1.36 - 1.2 * mu, 1.5 ) );
	float self = vMisc.z;
	float sunTerm = mix( 0.75, 1.0, wrapL * wrapL ) * self + 3.0 * hg * ( 1.0 - 0.5 * dens ) * self;
	vec3 amb = uSky * mix( 0.3, 0.5, nw.y * 0.5 + 0.5 ) + uSunCol * uGround * 0.35 * ( 0.6 + 0.4 * ( 0.5 - 0.5 * nw.y ) ) * smoothstep( -0.15, 0.6, self );
	vec3 col = vCol.rgb / 3.14159 * ( uSunCol * sunTerm + amb );
	dens *= vCol.a;
	// Soft where it meets the ground, by the length of the ray left before it hits the sand.
	dens *= smoothstep( 0.0, 0.3 * vSize * vAsp, ( vWorld.y - vMisc.w + 0.05 * vSize * n ) / max( abs( view.y ), 0.12 ) );
	dens *= smoothstep( 1.0, 4.0, length( vWorld - cameraPosition ) );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	gl_FragColor = vec4( gl_FragColor.rgb * dens, dens );
}
`;

const GRAIN_VERT = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iVel;
attribute vec4 iCol;
attribute vec2 iMisc;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vMisc;
varying float vLen;
#include <fog_pars_vertex>
void main() {
	vec4 mvPosition = viewMatrix * vec4( iPos.xyz, 1.0 );
	vec3 vv = mat3( viewMatrix ) * iVel.xyz;
	vec2 d = vv.xy;
	float l = length( d );
	vec2 dir = l > 1e-4 ? d / l : vec2( 0.0, 1.0 );
	vec2 side = vec2( - dir.y, dir.x );
	float len = iPos.w * ( 1.0 + 2.0 * iMisc.y ) + l * iVel.w;
	mvPosition.xy += side * position.x * iPos.w + dir * position.y * len;
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy + 0.5;
	vCol = iCol;
	vMisc = iMisc;
	vLen = len / max( iPos.w, 1e-3 );
	#include <fog_vertex>
}
`;

const GRAIN_FRAG = /* glsl */ `
uniform sampler2D tNoise;
uniform vec3 uSunCol;
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uTime;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vMisc;
varying float vLen;
#include <fog_pars_fragment>
void main() {
	vec2 p = vUv * 2.0 - 1.0;
	float a = ( 1.0 - p.x * p.x ) * ( 1.0 - smoothstep( 0.4, 1.0, abs( p.y ) ) );
	if ( vMisc.y > 0.5 ) {
		// Sheet: a ribbon of pouring sand, eroded into strands along its length.
		float st = texture( tNoise, vec2( p.x * 0.45 + vMisc.x, p.y * 0.08 * vLen + vMisc.x * 3.0 - uTime * 0.6 ) ).r;
		float st2 = texture( tNoise, vec2( p.x * 1.3 + vMisc.x * 5.0, p.y * 0.2 * vLen ) ).g;
		a = ( 1.0 - smoothstep( 0.55, 1.0, abs( p.x ) ) ) * ( 1.0 - smoothstep( 0.5, 1.0, abs( p.y ) ) );
		a *= smoothstep( 0.38, 0.62, st * 0.7 + st2 * 0.5 );
	}
	a *= vCol.a;
	if ( a < 0.004 ) discard;
	vec3 col = vCol.rgb / 3.14159 * ( uSunCol * 0.85 + uSky * 0.35 + uSunCol * uGround * 0.3 );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	gl_FragColor = vec4( gl_FragColor.rgb * a, a );
}
`;

/** Tileable fbm value-noise texture (4 independent channels), built once on the CPU. */
function makeNoiseTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  const hash = (x, y, c) => {
    let h = (x * 374761393 + y * 668265263 + c * 2246822519) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const vnoise = (x, y, per, c) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const m = (v) => ((v % per) + per) % per;
    const a = hash(m(xi), m(yi), c);
    const b = hash(m(xi + 1), m(yi), c);
    const cc = hash(m(xi), m(yi + 1), c);
    const d = hash(m(xi + 1), m(yi + 1), c);
    return a + (b - a) * ux + (cc - a) * uy + (a - b - cc + d) * ux * uy;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (let c = 0; c < 4; c++) {
        let s = 0;
        let amp = 0.5;
        let per = 4 + c;
        for (let o = 0; o < 5; o++) {
          s += amp * vnoise((x / size) * per, (y / size) * per, per, c * 7 + o);
          per *= 2;
          amp *= 0.5;
        }
        data[(y * size + x) * 4 + c] = Math.min(255, Math.max(0, Math.round(s * 255 * 1.03)));
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------------------
// Effects system
// ---------------------------------------------------------------------------------------

/**
 * @typedef {Object} FxSource  per-frame input from wormSystem
 * @property {Float32Array} spine   WORM.NODE x 3 RGBA, world space (simulation layout)
 * @property {number} speed         m/s
 * @property {number} emergence     0..1 at the head
 * @property {{x: number, y: number, z: number}} [velocity]  head velocity
 * @property {string} [phase]       PLAN phase name
 * @property {boolean} [surging]
 * @property {number} [rearing]     0..1, front third raised (surfacing / rearing cloud)
 * @property {number} [jaw]         mouth-open amount 0..1
 * @property {number} [jawRate]     its rate, 1/s
 * @property {number} [lipSand]     sand still on the lips 0..1
 * @property {Float32Array|null} [lipRim]  lip rim points, spine space (wormMesh.lipRim)
 */

const PUFF_KEYS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 's0', 's1', 'a', 'drag', 'lift', 'rot', 'spin', 'gy', 'r', 'g', 'b', 'burst', 'thin', 'asp', 'dark'];
const GRAIN_KEYS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 'w', 'a', 'drag', 'grav', 'floor', 'shade', 'seed', 'sheet', 'dark'];

/** Struct-of-arrays pool, keeping live entries when resized. */
function makeSoA(keys, n, old, live) {
  const o = {};
  for (const k of keys) {
    o[k] = new Float32Array(n);
    if (old) o[k].set(old[k].subarray(0, Math.min(live, n)));
  }
  o.depth = new Float32Array(n);
  o.shadow = new Float32Array(n);
  o.order = new Uint16Array(n);
  o.list = keys.map((k) => o[k]);
  return o;
}

/**
 * Create the Waker effects.
 * @param {import('../main.js').Ctx} ctx
 * @param {{ uniforms?: Record<string, {value: any}> }} [opts]  the hide's shared uniforms: the furrow
 *   reads the spine texture, and the effects set `uBank` and `uShed`
 * @returns {WakerFx}
 */
export function createWormFx(ctx, opts) {
  const { scene, camera, world, events } = ctx;
  let preset = presetOf(ctx.quality);

  const noiseTex = makeNoiseTexture();
  const shared = {
    uSunCol: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSky: { value: new THREE.Color() },
    uGround: { value: new THREE.Color('#c8a474') },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    uTime: { value: 0 },
  };
  const blend = {
    transparent: true,
    depthWrite: false,
    fog: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  };
  const quad = () => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.instanceCount = 0;
    return g;
  };
  const inst = (n, k) => new THREE.InstancedBufferAttribute(new Float32Array(n * k), k).setUsage(THREE.DynamicDrawUsage);

  // ---- Puff layer -------------------------------------------------------------------
  let PN = 0;
  let steadyCap = 0;
  /** @type {any} */
  let pu = null;
  let puffAlive = 0;
  const puffGeo = quad();
  let pPos, pCol, pMisc;
  const puffMat = new THREE.ShaderMaterial({
    name: 'waker-dust',
    uniforms: Object.assign(THREE.UniformsUtils.merge([THREE.UniformsLib.fog]), fogUniforms(), shared, { tNoise: { value: noiseTex } }),
    vertexShader: PUFF_VERT,
    fragmentShader: PUFF_FRAG,
    ...blend,
  });
  const puffMesh = new THREE.Mesh(puffGeo, puffMat);
  puffMesh.frustumCulled = false;
  puffMesh.renderOrder = 12;
  puffMesh.name = 'waker-dust';
  scene.add(puffMesh);

  // ---- Grain layer ------------------------------------------------------------------
  let GN = 0;
  /** @type {any} */
  let gr = null;
  let grainAlive = 0;
  const grainGeo = quad();
  let gPos, gVel, gCol, gMisc;
  const grainMat = new THREE.ShaderMaterial({
    name: 'waker-grain',
    uniforms: Object.assign(THREE.UniformsUtils.merge([THREE.UniformsLib.fog]), fogUniforms(), {
      uSunCol: shared.uSunCol, uSky: shared.uSky, uGround: shared.uGround, uTime: shared.uTime, tNoise: { value: noiseTex },
    }),
    vertexShader: GRAIN_VERT,
    fragmentShader: GRAIN_FRAG,
    ...blend,
  });
  const grainMesh = new THREE.Mesh(grainGeo, grainMat);
  grainMesh.frustumCulled = false;
  grainMesh.renderOrder = 11;
  grainMesh.name = 'waker-grain';
  scene.add(grainMesh);

  /** (Re)allocate both pools for a preset; live particles are kept up to the new size. */
  function allocPools(p) {
    const cap = FX_CAPACITY[p];
    pu = makeSoA(PUFF_KEYS, cap.puffs, pu, puffAlive);
    puffAlive = Math.min(puffAlive, cap.puffs);
    PN = cap.puffs;
    steadyCap = Math.floor(PN * STEADY_SHARE);
    gr = makeSoA(GRAIN_KEYS, cap.grains, gr, grainAlive);
    grainAlive = Math.min(grainAlive, cap.grains);
    GN = cap.grains;
    // Free the old GPU buffers before swapping attributes in.
    puffGeo.dispose();
    grainGeo.dispose();
    pPos = inst(PN, 4);
    pCol = inst(PN, 4);
    pMisc = inst(PN, 4);
    puffGeo.setAttribute('iPos', pPos);
    puffGeo.setAttribute('iCol', pCol);
    puffGeo.setAttribute('iMisc', pMisc);
    gPos = inst(GN, 4);
    gVel = inst(GN, 4);
    gCol = inst(GN, 4);
    gMisc = inst(GN, 2);
    grainGeo.setAttribute('iPos', gPos);
    grainGeo.setAttribute('iVel', gVel);
    grainGeo.setAttribute('iCol', gCol);
    grainGeo.setAttribute('iMisc', gMisc);
  }
  allocPools(preset);
  const offQuality = events.on('quality:change', () => {
    const p = presetOf(ctx.quality);
    if (p === preset) return;
    preset = p;
    allocPools(p);
  });

  // ---- Ploughed furrow --------------------------------------------------------------
  // Real relief: bow heap, banked sand on the flanks, berms and the churned floor behind.
  const furrow = createFurrow(ctx, { uniforms: opts?.uniforms, noise: noiseTex });
  const hideU = opts?.uniforms ?? null;
  // Sections run backwards along the path and samples toward the left: this winding faces up.
  const stripIndex = (sections, across) => {
    const idx = [];
    for (let j = 0; j < sections - 1; j++) {
      for (let i = 0; i < across - 1; i++) {
        const a = j * across + i;
        idx.push(a, a + across, a + 1, a + 1, a + across, a + across + 1);
      }
    }
    return idx;
  };

  // ---- Far shadow ribbon ---------------------------------------------------------------
  // The body's shadow beyond the sun's cascades (the proxy casts inside them): each spine
  // section's silhouette projected along the sun onto the sand, multiplied onto the terrain,
  // faded out where the outermost cascade already holds the shadow. No gap along 420 m.
  const FS_STEP = 2;
  const FS_N = Math.ceil(SPINE_NODES / FS_STEP);
  const FS_ACROSS = 5;
  const FS_PROFILE = [0.25, 0.8, 1, 0.8, 0.25];
  const fsGeo = new THREE.BufferGeometry();
  const fsPos = new Float32Array(FS_N * FS_ACROSS * 3);
  const fsShade = new Float32Array(FS_N * FS_ACROSS);
  fsGeo.setIndex(stripIndex(FS_N, FS_ACROSS));
  fsGeo.setAttribute('position', new THREE.BufferAttribute(fsPos, 3).setUsage(THREE.DynamicDrawUsage));
  fsGeo.setAttribute('aShade', new THREE.BufferAttribute(fsShade, 1).setUsage(THREE.DynamicDrawUsage));
  const fsMat = new THREE.ShaderMaterial({
    name: 'waker-far-shadow',
    vertexShader: /* glsl */ `
attribute float aShade;
varying float vShade;
void main() {
	vShade = aShade;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`,
    fragmentShader: /* glsl */ `
varying float vShade;
void main() { gl_FragColor = vec4( vec3( 1.0 - clamp( vShade, 0.0, 0.9 ) ), 1.0 ); }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const fsMesh = new THREE.Mesh(fsGeo, fsMat);
  fsMesh.frustumCulled = false;
  fsMesh.renderOrder = 4;
  fsMesh.name = 'waker-far-shadow';
  fsMesh.visible = false;
  scene.add(fsMesh);
  /** Frames between far-shadow rebuilds. */
  const FS_EVERY = { low: 3, medium: 2, high: 1, ultra: 1 };
  let fsOn = false;
  /** The strip holds a whole shadow of this Waker (else all sections are done at once). */
  let fsWhole = false;
  /** Metres a section must lie inside the shadow maps, beyond its own radius, to be left out. */
  const FS_CLEAR = 24;
  const fsLight = { right: new THREE.Vector3(), up: new THREE.Vector3(), dir: new THREE.Vector3(), c: new THREE.Vector3() };
  const Y_UP = new THREE.Vector3(0, 1, 0);

  // ---- Shared particle types (flank spray, swell crest) ------------------------------
  const SPRAY = { count: 1, life: 1.1, size0: 0.8, size1: 2.4, speed: 1, up: 0, spread: 0.5, inherit: 1, drag: 1.5, gravity: -8, windFollow: 0.4, alpha: 0.45, color: [0.58, 0.37, 0.18] };
  const CREST = { count: 1, life: 2, size0: 2, size1: 6, speed: 1, up: 0, spread: 1, inherit: 1, drag: 1.0, gravity: -2, windFollow: 0.5, alpha: 0.35, color: [0.58, 0.37, 0.18] };
  let registered = false;
  const ensureTypes = () => {
    const ps = ctx.systems?.particles;
    if (registered || !ps || !ps.register) return;
    ps.register('waker-spray', SPRAY);
    ps.register('waker-crest', CREST);
    registered = true;
  };

  // ---- Scratch state ------------------------------------------------------------------
  const SAND_BASE = new THREE.Color('#c8a474');
  const sandCol = SAND_BASE.clone();
  let sandColAt = -1e9;
  const tmpV = { x: 0, y: 0, z: 0 };
  const tmpP = { x: 0, y: 0, z: 0 };
  const acc = { bowDust: 0, bowWave: 0, bowGrain: 0, bowSheet: 0, flank: 0, flankGrain: 0, shed: 0, plume: 0, front: 0, crest: 0, rear: 0, rearBig: 0, rearShed: 0, lip: 0, lipDust: 0 };
  let shed = 0.15;
  let lastE = 0;
  let lastSpine = null;
  let lastSpeed = 0;
  let headVX = 0;
  let headVZ = 0;
  let visible = true;
  let clock = 0;
  let frame = 0;
  const wakeBase = new Float32Array(SPINE_NODES * 12);
  /** Steady-emitter rate scale: rates are authored for High's steady share. */
  const rateScale = () => steadyCap / (FX_CAPACITY.high.puffs * STEADY_SHARE);
  const grainScale = () => GN / FX_CAPACITY.high.grains;

  // Node accessors over the current spine.
  let S = /** @type {Float32Array} */ (wakeBase);
  const nx = (i) => S[i * 4];
  const ny = (i) => S[i * 4 + 1];
  const nz = (i) => S[i * 4 + 2];
  const nR = (i) => S[i * 4 + 3];
  const nSand = (i) => S[ROW + i * 4 + 3];
  const nE = (i) => S[2 * ROW + i * 4 + 3];
  /** Right vector of node i into out (cross(f, up)). */
  const nodeRight = (i, out) => {
    const fx = S[ROW + i * 4], fy = S[ROW + i * 4 + 1], fz = S[ROW + i * 4 + 2];
    const ux = S[2 * ROW + i * 4], uy = S[2 * ROW + i * 4 + 1], uz = S[2 * ROW + i * 4 + 2];
    const rx = fy * uz - fz * uy;
    const ry = fz * ux - fx * uz;
    const rz = fx * uy - fy * ux;
    const l = Math.hypot(rx, ry, rz) || 1;
    out.x = rx / l;
    out.y = ry / l;
    out.z = rz / l;
    return out;
  };
  const right = { x: 0, y: 0, z: 0 };
  const sampleNode = (s) => Math.min(SPINE_NODES - 1, Math.max(0, Math.round(s / SPINE_DS)));
  /** Visible sand height at (x, z): terrain plus the current wake bulge. */
  const sandAt = (x, z) => world.heightAt(x, z) + wakeHeightAt(x, z);
  const lerpN = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
  const rnd = (a, b) => a + (b - a) * Math.random();
  const farShadow = () => ctx.world?.farShadow ?? ctx.systems?.world?.terrain?.farShadow ?? null;

  /**
   * Take a puff slot. Steady emitters only get one while the pool is below its steady share;
   * bursts take any free slot, then evict the steady puff closest to the end of its life.
   * @returns {number} slot index or -1
   */
  function puffSlot(steady) {
    if (steady) return puffAlive < steadyCap ? puffAlive++ : -1;
    if (puffAlive < PN) return puffAlive++;
    let best = -1;
    let bt = -1;
    for (let i = 0; i < puffAlive; i++) {
      if (pu.burst[i]) continue;
      const f = pu.age[i] / pu.life[i];
      if (f > bt) {
        bt = f;
        best = i;
      }
    }
    return best;
  }

  /**
   * Spawn one dust puff.
   * @returns {number} slot or -1
   */
  function puff(x, y, z, vx, vy, vz, life, s0, s1, alpha, drag, lift, groundY, steady = true) {
    const i = puffSlot(steady);
    if (i < 0) return -1;
    pu.x[i] = x; pu.y[i] = y; pu.z[i] = z;
    pu.vx[i] = vx; pu.vy[i] = vy; pu.vz[i] = vz;
    pu.age[i] = 0; pu.life[i] = life; pu.s0[i] = s0; pu.s1[i] = s1; pu.a[i] = alpha;
    pu.drag[i] = drag; pu.lift[i] = lift; pu.rot[i] = Math.random() * 6.283; pu.spin[i] = (Math.random() - 0.5) * 0.15;
    pu.gy[i] = groundY;
    pu.burst[i] = steady ? 0 : 1;
    pu.thin[i] = 0;
    pu.asp[i] = 1;
    // The lit sand's own colour (linear), lightly varied: no fog or grey mixed in. Dust raised
    // in a dune's shadow starts dark (the far terrain shadow at the spawn point).
    const fsh = farShadow();
    const lit = fsh ? fsh.sampleAt(x, y, z) : 1;
    const k = rnd(0.95, 1.15) * (0.42 + 0.58 * lit);
    const lum = 0.2126 * sandCol.r + 0.7152 * sandCol.g + 0.0722 * sandCol.b;
    pu.r[i] = (sandCol.r * 0.78 + lum * 0.22) * k;
    pu.g[i] = (sandCol.g * 0.78 + lum * 0.22) * k;
    pu.b[i] = (sandCol.b * 0.78 + lum * 0.22) * k;
    return i;
  }
  /** Spawn one sand streak (sheet = wide eroded ribbon). */
  function grain(x, y, z, vx, vy, vz, life, w, alpha, drag, grav, floorY, sheet = 0) {
    if (grainAlive >= GN) return -1;
    const i = grainAlive++;
    gr.x[i] = x; gr.y[i] = y; gr.z[i] = z;
    gr.vx[i] = vx; gr.vy[i] = vy; gr.vz[i] = vz;
    gr.age[i] = 0; gr.life[i] = life; gr.w[i] = w; gr.a[i] = alpha; gr.drag[i] = drag; gr.grav[i] = grav;
    gr.floor[i] = floorY; gr.shade[i] = 0.8 + 0.3 * Math.random();
    gr.seed[i] = Math.random();
    gr.sheet[i] = sheet;
    return i;
  }

  // ---- Emitters -----------------------------------------------------------------------

  /**
   * Bow wave: a V-shaped sheet thrown off both sides of the beak, anchored on the sand line
   * of the first stations: wide pouring sheets, dense grain streaks and low dust.
   */
  const flat = (i, k) => {
    if (i >= 0) pu.asp[i] = k;
    return i;
  };
  function emitBow(dt, v, e, s01, fx, fz) {
    const rs = rateScale();
    const gs = grainScale();
    const k = s01 * Math.min(1, e * 2);
    acc.bowDust += 110 * k * dt * rs;
    acc.bowGrain += 320 * k * dt * gs;
    acc.bowSheet += 90 * k * dt * gs;
    const spawnPoint = (side, out) => {
      const i = sampleNode(rnd(0, 9 * HK));
      nodeRight(i, right);
      const dy = nSand(i) - ny(i);
      const hw = sandLineHalfWidth(nR(i), dy);
      const lat = (hw > 0 ? hw : nR(i) * 0.8) + 0.3;
      out.x = nx(i) + right.x * lat * side + fx * rnd(-1, 2);
      out.z = nz(i) + right.z * lat * side + fz * rnd(-1, 2);
      out.y = sandAt(out.x, out.z) + 0.8 * furrow.bank;
      return i;
    };
    while (acc.bowSheet >= 1) {
      acc.bowSheet -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      spawnPoint(side, tmpP);
      const out = rnd(5, 11);
      const vy = rnd(6, 12);
      grain(tmpP.x, tmpP.y + 0.2, tmpP.z,
        right.x * out * side + fx * 0.45 * v, vy, right.z * out * side + fz * 0.45 * v,
        (1.7 * vy) / 16, rnd(0.9, 1.8), 0.55, 0.5, -16, tmpP.y - 0.3, 1);
    }
    while (acc.bowGrain >= 1) {
      acc.bowGrain -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      spawnPoint(side, tmpP);
      const out = rnd(4, 10);
      const vy = rnd(7, 15);
      grain(tmpP.x, tmpP.y + 0.2, tmpP.z,
        right.x * out * side + fx * 0.5 * v, vy, right.z * out * side + fz * 0.5 * v,
        (1.7 * vy) / 18, rnd(0.18, 0.4), 0.85, 0.3, -18, tmpP.y - 0.3);
    }
    // Bow dust grows with speed: at cruise and surge it billows well clear of the head.
    const big = sstep(18 * VK, 50 * VK, v);
    while (acc.bowDust >= 1) {
      acc.bowDust -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      spawnPoint(side, tmpP);
      const out = rnd(3, 8) * (1 + big);
      flat(puff(tmpP.x, tmpP.y + 0.8, tmpP.z,
        right.x * out * side + fx * 0.4 * v, rnd(2.5, 6), right.z * out * side + fz * 0.4 * v,
        rnd(1.2, 1.9) * (1 + 0.8 * big), rnd(2.5, 4) * (1 + big), rnd(8, 13) * (1 + 1.2 * big), 0.5, 1.4, -0.5, tmpP.y), rnd(0.6, 0.85));
    }
    // Bow wave above 20 m/s: a sheet of large low puffs thrown out to both sides of the
    // head, the dune parting ahead of the animal.
    acc.bowWave += 26 * sstep(18 * VK, 32 * VK, v) * Math.min(1, e * 2) * dt * rs;
    while (acc.bowWave >= 1) {
      acc.bowWave -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      spawnPoint(side, tmpP);
      const out = rnd(6, 14);
      flat(puff(tmpP.x + fx * rnd(2, 8), tmpP.y + 0.6, tmpP.z + fz * rnd(2, 8),
        right.x * out * side + fx * 0.55 * v, rnd(1, 2.6), right.z * out * side + fz * 0.55 * v,
        rnd(2.8, 4.2), rnd(6, 9), rnd(22, 34), 0.34, 0.9, -0.2, tmpP.y), rnd(0.32, 0.5));
    }
  }

  /** Flank: a continuous low curl of small puffs and grains along s 6..110. */
  function emitFlank(dt, v, s01, fx, fz) {
    const ps = ctx.systems?.particles;
    // Grows with speed squared: a curl at a crawl, a rolling bank at surge.
    acc.flank += (52 * s01 + 60 * s01 * s01) * dt * rateScale();
    acc.flankGrain += 260 * s01 * dt * grainScale();
    const at = (out) => {
      const i = sampleNode(rnd(6 * HK, 110 * LK));
      nodeRight(i, right);
      const hw = sandLineHalfWidth(nR(i), nSand(i) - ny(i));
      if (hw <= 0) return 0;
      const side = Math.random() < 0.5 ? -1 : 1;
      out.x = nx(i) + right.x * (hw + 0.3) * side;
      out.z = nz(i) + right.z * (hw + 0.3) * side;
      out.y = sandAt(out.x, out.z) + 0.8 * furrow.bank;
      return side;
    };
    while (acc.flankGrain >= 1) {
      acc.flankGrain -= 1;
      const side = at(tmpP);
      if (!side) continue;
      const out = rnd(2, 5);
      const vy = rnd(2.5, 6);
      const sheet = Math.random() < 0.35 ? 1 : 0;
      grain(tmpP.x, tmpP.y + 0.1, tmpP.z, right.x * out * side + fx * 0.25 * v, vy, right.z * out * side + fz * 0.25 * v,
        rnd(0.5, 0.9), sheet ? rnd(0.7, 1.4) : rnd(0.12, 0.3), sheet ? 0.5 : 0.7, 0.4, -16, tmpP.y - 0.2, sheet);
    }
    while (acc.flank >= 1) {
      acc.flank -= 1;
      const side = at(tmpP);
      if (!side) continue;
      const out = rnd(1.5, 4);
      tmpV.x = right.x * out * side + fx * 0.2 * v;
      tmpV.y = rnd(1, 2.5);
      tmpV.z = right.z * out * side + fz * 0.2 * v;
      if (ps && registered && Math.random() < 0.3) ps.emit('waker-spray', tmpP, tmpV, SPRAY);
      // Low and wide: it rolls along the bank and never stands up as a ball.
      flat(puff(tmpP.x, tmpP.y + 0.3, tmpP.z, tmpV.x, tmpV.y * 0.45, tmpV.z, rnd(1.8, 3) * (1 + 0.6 * s01), rnd(3, 5) * (1 + 0.5 * s01), rnd(9, 15) * (1 + 0.8 * s01), 0.2 + 0.1 * s01, 1.5, -0.35, tmpP.y), rnd(0.3, 0.48));
    }
  }

  /** Arc position of a ring groove close to s. */
  const grooveNear = (s) => {
    const G = DEFAULT_RINGS.grooves;
    let lo = 0;
    let hi = G.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (G[m].s < s) lo = m + 1;
      else hi = m;
    }
    return G[lo].s;
  };

  /** Sand running out of the grooves: streaks and short sheets falling down the flanks. */
  function emitShed(dt, rate, sMax, bvx, bvz) {
    acc.shed += rate * dt * grainScale();
    while (acc.shed >= 1) {
      acc.shed -= 1;
      // Out of the ring grooves, where the sand lies, more than off the bands between them.
      let s = rnd(2, sMax);
      if (Math.random() < 0.75) s = grooveNear(s);
      const i = sampleNode(s);
      const th = rnd(-80, 80) * (Math.PI / 180);
      nodeRight(i, right);
      const ux = S[2 * ROW + i * 4], uy = S[2 * ROW + i * 4 + 1], uz = S[2 * ROW + i * 4 + 2];
      const R = nR(i) + 0.4;
      const lx = Math.sin(th) * R * 1.06;
      const ly = Math.cos(th) * R * 0.94;
      const px = nx(i) + right.x * lx + ux * ly;
      const py = ny(i) + right.y * lx + uy * ly;
      const pz = nz(i) + right.z * lx + uz * ly;
      if (py < nSand(i) + 0.3) continue;
      const ox = right.x * Math.sin(th) + ux * 0.2;
      const oz = right.z * Math.sin(th) + uz * 0.2;
      const fall = Math.sqrt((2 * Math.max(0.5, py - nSand(i))) / 14);
      const sheet = Math.random() < 0.25 ? 1 : 0;
      grain(px, py, pz, 0.6 * bvx + ox * rnd(0.6, 1.6), -rnd(1, 3), 0.6 * bvz + oz * rnd(0.6, 1.6),
        Math.min(5, fall + 0.2), sheet ? rnd(1.2, 2.8) : rnd(0.2, 0.4), sheet ? 0.5 : 0.65, 0.4, -14, nSand(i) - 0.3, sheet);
      if (Math.random() < 0.03) {
        puff(px, py - 2, pz, ox * 1.5, -1, oz * 1.5, rnd(2.5, 4), rnd(2, 3), rnd(5, 9), 0.22, 0.8, 0.3, nSand(i));
      }
    }
  }

  /**
   * Sand spilling off the four lips as they part (docs/notes/v2-mouth.md section 5): sheets
   * and streaks from the rims, `LIP_SPILL` grains/s at High for all four lobes at k = 1.
   * The rim points come in spine space (wormMesh.lipRim: 4 lobes x 5 points) and are placed
   * with the snout's frame. No new draw call or buffers: the shared grain pool.
   * @param {number} dt @param {number} k  rate factor (opening rate + lip sand)
   * @param {Float32Array} rim @param {number} bvx @param {number} bvz
   */
  function emitLipSpill(dt, k, rim, bvx, bvz) {
    acc.lip += LIP_SPILL * k * dt * grainScale();
    acc.lipDust += LIP_DUST * k * dt * rateScale();
    if (acc.lip < 1 && acc.lipDust < 1) return;
    // Snout frame: forward f, right r = f x up, up u = r x f.
    const fx = S[ROW], fy = S[ROW + 1], fz = S[ROW + 2];
    const hx0 = S[2 * ROW], hy0 = S[2 * ROW + 1], hz0 = S[2 * ROW + 2];
    let rx = fy * hz0 - fz * hy0, ry = fz * hx0 - fx * hz0, rz = fx * hy0 - fy * hx0;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    const px0 = S[0], py0 = S[1], pz0 = S[2];
    const nP = RIM_POINTS;
    while (acc.lip >= 1 || acc.lipDust >= 1) {
      const dust = acc.lip < 1;
      if (dust) acc.lipDust -= 1;
      else acc.lip -= 1;
      const lobe = Math.floor(Math.random() * 4);
      const j = Math.floor(Math.random() * (nP - 1));
      const w = Math.random();
      const a = (lobe * nP + j) * 3;
      const b = a + 3;
      const qx = rim[a] + (rim[b] - rim[a]) * w;
      const qy = rim[a + 1] + (rim[b + 1] - rim[a + 1]) * w;
      const qs = rim[a + 2] + (rim[b + 2] - rim[a + 2]) * w;
      const x = px0 + rx * qx + ux * qy - fx * qs;
      const y = py0 + ry * qx + uy * qy - fy * qs;
      const z = pz0 + rz * qx + uz * qy - fz * qs;
      const g = sandAt(x, z);
      if (y < g + 0.5) continue;
      // Thrown outward off the rim as the lobe swings back, then falling.
      const ql = Math.hypot(qx, qy) || 1;
      const ox = (rx * qx + ux * qy) / ql, oy = (ry * qx + uy * qy) / ql, oz = (rz * qx + uz * qy) / ql;
      const out = rnd(1, 3.5) * (0.6 + 0.4 * Math.min(2, k));
      // Long enough to fall the whole way from a reared head (about 110 m, 4 s).
      const fall = Math.sqrt((2 * Math.max(0.5, y - g)) / 14);
      if (dust) {
        // A dust curtain trailing below the rim, sinking and spreading as it falls.
        const j = puff(x + ox * 1.5, y - rnd(1, 4), z + oz * 1.5, 0.5 * bvx + ox * rnd(1, 3), -rnd(3, 7), 0.5 * bvz + oz * rnd(1, 3),
          Math.min(6, fall + rnd(1, 2)), rnd(2.5, 4.5), rnd(9, 15), 0.34, 0.5, -1.2, g);
        if (j >= 0) pu.thin[j] = 2;
        continue;
      }
      const sheet = Math.random() < 0.55 ? 1 : 0;
      const gi = grain(x, y, z, 0.6 * bvx + ox * out, oy * out - rnd(0, 1.5), 0.6 * bvz + oz * out,
        Math.min(6, fall + 0.6), sheet ? rnd(3, 6) : rnd(0.25, 0.5), sheet ? 0.6 : 0.8, 0.3, -14, g - 0.3, sheet);
      // Damp sand from inside the lips: darker than the sunlit dunes it falls against.
      if (gi >= 0) gr.shade[gi] = rnd(0.5, 0.72);
    }
  }

  /**
   * Dust plume: columns rising off the flanks along the whole body and drifting downwind,
   * to about 60 m at cruise and far higher at surge. On approach the hanging plume is the
   * tell that something is coming (PLAN 3.4), so it is stronger, not weaker.
   */
  function emitPlume(dt, surge, approach, windX, windZ, v = 10) {
    const s01 = speed01(v);
    acc.plume += (2.2 + 0.16 * v) * (1 + 1.6 * surge) * (approach ? 1.4 : 1) * dt * rateScale();
    const a = Math.min(0.5, 0.15 + 0.004 * v + (approach ? 0.17 : 0));
    const tall = 1 + 0.9 * surge + 0.3 * s01 + (approach ? 0.5 : 0);
    while (acc.plume >= 1) {
      acc.plume -= 1;
      // Biased toward the front half, where the body cuts the sand hardest.
      const s = Math.pow(Math.random(), 1.4) * WORM.LENGTH;
      const i = sampleNode(s);
      nodeRight(i, right);
      const hw = sandLineHalfWidth(nR(i), nSand(i) - ny(i)) || nR(i);
      const side = Math.random() < 0.5 ? -1 : 1;
      const x = nx(i) + right.x * (hw + rnd(0, 8)) * side;
      const z = nz(i) + right.z * (hw + rnd(0, 8)) * side;
      const g = sandAt(x, z);
      // Under way it is a long low haze along the flanks: wide, faint and close to the ground, so
      // single puffs never stand out against the sky as balls.
      const j = approach
        ? puff(x, g + rnd(2, 8), z, windX * 6 + right.x * side * rnd(1, 4), rnd(3, 6) * tall, windZ * 6 + right.z * side * rnd(1, 4),
          rnd(9, 14), rnd(9, 14), rnd(30, 46) * tall, a, 0.55, 0.35 * tall, g)
        : puff(x, g + rnd(0.5, 3), z, windX * 6 + right.x * side * rnd(1, 4), rnd(0.5, 1.5) * tall, windZ * 6 + right.z * side * rnd(1, 4),
          rnd(9, 14), rnd(18, 28), rnd(52, 80) * tall, a * 0.5, 0.55, 0.05 * tall, g);
      if (j >= 0) {
        pu.thin[j] = 2;
        pu.asp[j] = approach ? 0.9 : rnd(0.2, 0.32);
      }
    }
  }

  /**
   * Approach front: a low wall of dust rolling ahead of the bow swell while the body is under
   * the sand, so the arrival reads from 1 km as a travelling swell and dust front.
   */
  function emitFront(dt, v, fx, fz) {
    acc.front += 13 * sstep(6, 24, v) * dt * rateScale();
    while (acc.front >= 1) {
      acc.front -= 1;
      const lat = rnd(-1, 1) * (BOW.RADIUS + 10);
      const ahead = rnd(4, 26);
      const x = nx(0) + fx * ahead - fz * lat;
      const z = nz(0) + fz * ahead + fx * lat;
      const g = sandAt(x, z);
      const j = puff(x, g + rnd(1, 6), z, fx * 0.55 * v + -fz * lat * 0.08, rnd(4, 9), fz * 0.55 * v + fx * lat * 0.08,
        rnd(11, 17), rnd(14, 22), rnd(60, 90), 0.6, 0.6, 0.6, g);
      if (j >= 0) {
        pu.thin[j] = 2;
        pu.asp[j] = rnd(0.6, 0.85);
      }
    }
  }

  function emitCrest(dt, e, v, fx, fz) {
    const ps = ctx.systems?.particles;
    acc.crest += 14 * dt * rateScale() * (1 - sstep(0.15, 0.3, e));
    while (acc.crest >= 1) {
      acc.crest -= 1;
      const i = sampleNode(rnd(-6 * HK, 40 * LK));
      tmpP.x = nx(i) + fx * (i === 0 ? 6 * HK : 0);
      tmpP.z = nz(i) + fz * (i === 0 ? 6 * HK : 0);
      tmpP.y = sandAt(tmpP.x, tmpP.z) + 1.2;
      tmpV.x = fx * 0.6 * v;
      tmpV.y = rnd(1, 2);
      tmpV.z = fz * 0.6 * v;
      if (ps && registered) ps.emit('waker-crest', tmpP, tmpV, CREST);
      else puff(tmpP.x, tmpP.y, tmpP.z, tmpV.x, tmpV.y, tmpV.z, 2, 2, 6, 0.35, 1, 0.1, tmpP.y - 1.2);
    }
  }

  /**
   * Towering cloud where a raised body leaves the sand, in layers:
   * - a dense, fast-turning ring of small (5..14 m) puffs hugging the base;
   * - a few large thin puffs behind the body and downwind only, never between the camera
   *   and the raised body;
   * - sheets of sand pouring off the raised front third.
   */
  function emitRear(dt, k, windX, windZ) {
    let base = SPINE_NODES - 1;
    for (let i = 0; i < SPINE_NODES; i++) {
      if (ny(i) - nR(i) * 0.94 < nSand(i) + 1) {
        base = i;
        break;
      }
    }
    const bx = nx(base);
    const bz = nz(base);
    // Horizontal direction from the base toward the camera.
    let cx = camera.position.x - bx;
    let cz = camera.position.z - bz;
    const cl = Math.hypot(cx, cz) || 1;
    cx /= cl;
    cz /= cl;
    const rs = rateScale();
    acc.rear += 70 * k * dt * rs;
    while (acc.rear >= 1) {
      acc.rear -= 1;
      const i = Math.min(SPINE_NODES - 1, Math.max(0, base + Math.floor(rnd(-2, 7))));
      const ang = rnd(0, 6.283);
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const rad = nR(i) * rnd(0.9, 1.7);
      const x = nx(i) + ox * rad;
      const z = nz(i) + oz * rad;
      const g = sandAt(x, z);
      // On the camera side the ring stays low and small.
      const front = Math.max(0, ox * cx + oz * cz);
      const j = puff(x, g + rnd(0.5, 3), z,
        ox * rnd(4, 10) + windX * 2, rnd(1.5, 5) * (1 - 0.6 * front), oz * rnd(4, 10) + windZ * 2,
        rnd(4.5, 7), rnd(6, 10), rnd(18, 30) * (1 - 0.3 * front), 0.85, 0.8, 0.12 * (1 - front), g);
      if (j >= 0) pu.spin[j] = (Math.random() < 0.5 ? -1 : 1) * rnd(0.4, 0.9);
    }
    acc.rearBig += 14 * k * dt * rs;
    while (acc.rearBig >= 1) {
      acc.rearBig -= 1;
      // Away from the camera, biased downwind.
      let ax = -cx + windX * 1.5 + rnd(-0.6, 0.6);
      let az = -cz + windZ * 1.5 + rnd(-0.6, 0.6);
      const al = Math.hypot(ax, az) || 1;
      ax /= al;
      az /= al;
      const i = Math.min(SPINE_NODES - 1, base + Math.floor(rnd(0, 8)));
      const rad = nR(i) * rnd(1.2, 2.4);
      const x = nx(i) + ax * rad;
      const z = nz(i) + az * rad;
      const g = sandAt(x, z);
      const j = puff(x, g + rnd(6, 20), z, ax * rnd(2, 6) + windX * 4, rnd(4, 9), az * rnd(2, 6) + windZ * 4,
        rnd(11, 16), rnd(14, 20), rnd(45, 65), 0.36, 0.45, 0.4, g);
      if (j >= 0) pu.thin[j] = 2;
    }
    // Sheets pour off the raised front third.
    acc.rearShed += 260 * k * dt * grainScale();
    while (acc.rearShed >= 1) {
      acc.rearShed -= 1;
      const s = rnd(0, Math.max(4, base * SPINE_DS));
      const i = sampleNode(s);
      const th = rnd(-110, 110) * (Math.PI / 180);
      nodeRight(i, right);
      const ux = S[2 * ROW + i * 4], uy = S[2 * ROW + i * 4 + 1], uz = S[2 * ROW + i * 4 + 2];
      const R = nR(i) + 0.4;
      const lx = Math.sin(th) * R * 1.06;
      const ly = Math.cos(th) * R * 0.94;
      const px = nx(i) + right.x * lx + ux * ly;
      const py = ny(i) + right.y * lx + uy * ly;
      const pz = nz(i) + right.z * lx + uz * ly;
      const fall = Math.sqrt((2 * Math.max(0.5, py - nSand(i))) / 12);
      const sheet = Math.random() < 0.45 ? 1 : 0;
      grain(px, py, pz, right.x * Math.sin(th) * rnd(0.5, 2) + windX, -rnd(0.5, 2.5), right.z * Math.sin(th) * rnd(0.5, 2) + windZ,
        Math.min(5, fall + 0.3), sheet ? rnd(1.2, 2.6) : rnd(0.25, 0.5), sheet ? 0.5 : 0.6, 0.25, -12, nSand(i) - 0.3, sheet);
    }
  }

  /**
   * One-shot bursts (WP1 7.4). Bursts may evict steady dust, so they always get their count.
   * @param {'breach'|'land'|'collide'} kind
   * @param {number} [intensity]
   * @returns {{requested: number, spawned: number}} puffs
   */
  function burst(kind, intensity = 1) {
    const res = { requested: 0, spawned: 0 };
    if (!lastSpine) return res;
    S = lastSpine;
    const hx = nx(0);
    const hz = nz(0);
    const g = nSand(0);
    const sc = Math.min(1.5, PN / FX_CAPACITY.medium.puffs);
    const P = (...a) => {
      res.requested++;
      if (puff(...a, false) >= 0) res.spawned++;
    };
    if (kind === 'breach') {
      for (let k = 0; k < Math.round(60 * sc); k++) {
        const a = rnd(0, 6.283);
        const out = rnd(6, 16);
        P(hx + Math.cos(a) * 4 * HK, g + rnd(0, 6), hz + Math.sin(a) * 4 * HK, Math.cos(a) * out * 1.8, rnd(18, 40), Math.sin(a) * out * 1.8,
          rnd(4, 6.5), rnd(8, 12), rnd(34, 50), 0.6, 0.8, -12 * 0.12, g);
      }
      for (let k = 0; k < 120 * sc; k++) {
        const a = rnd(0, 6.283);
        const out = rnd(6, 16);
        const vy = rnd(14, 30);
        grain(hx + Math.cos(a) * 3 * HK, g + 1, hz + Math.sin(a) * 3 * HK, Math.cos(a) * out, vy, Math.sin(a) * out,
          0.85 * (2 * vy) / 18, rnd(0.4, 0.8), 0.9, 0.3, -18, g - 0.5, Math.random() < 0.3 ? 1 : 0);
      }
    } else if (kind === 'land') {
      const it = Math.max(0.5, Math.min(1, intensity));
      for (let k = 0; k < Math.round(90 * sc * it); k++) {
        const a = rnd(0, 6.283);
        const out = rnd(12, 28);
        P(hx + Math.cos(a) * 6 * HK, g + rnd(0, 4), hz + Math.sin(a) * 6 * HK, Math.cos(a) * out * 1.8, rnd(14, 32), Math.sin(a) * out * 1.8,
          rnd(4.5, 7), rnd(9, 13), rnd(36, 52), 0.6, 0.8, -12 * 0.12, g);
      }
      for (let k = 0; k < Math.round(40 * sc * it); k++) {
        const a = rnd(0, 6.283);
        P(hx + Math.cos(a) * 8 * HK, g + 1, hz + Math.sin(a) * 8 * HK, Math.cos(a) * 18, 1, Math.sin(a) * 18,
          rnd(5, 8), rnd(16, 22), rnd(55, 75), 0.3, 1.5, 0, g);
      }
      for (let k = 0; k < 200 * sc * it; k++) {
        const a = rnd(0, 6.283);
        const out = rnd(12, 28);
        const vy = rnd(10, 24);
        grain(hx + Math.cos(a) * 5 * HK, g + 1, hz + Math.sin(a) * 5 * HK, Math.cos(a) * out, vy, Math.sin(a) * out,
          0.85 * (2 * vy) / 18, rnd(0.4, 0.9), 0.9, 0.3, -18, g - 0.5, Math.random() < 0.3 ? 1 : 0);
      }
    } else if (kind === 'collide') {
      const it = Math.max(0.2, Math.min(1, intensity));
      const fx = S[ROW];
      const fz = S[ROW + 2];
      for (let k = 0; k < Math.round(80 * sc * it); k++) {
        const back = rnd(4, 10);
        P(hx + rnd(-4, 4) * HK, g + rnd(0, 3), hz + rnd(-4, 4) * HK, -fx * back + rnd(-3, 3), rnd(3, 8), -fz * back + rnd(-3, 3),
          rnd(2, 3), rnd(3, 4), rnd(10, 12), 0.5, 1.0, -6 * 0.12, g);
      }
    }
    return res;
  }

  const offBreach = events.on('worm:breach:start', () => burst('breach', 1));
  const offLand = events.on('worm:breach:land', (p) => burst('land', p && p.intensity));
  const offCollide = events.on('worm:collide', (p) => burst('collide', p && p.intensity));

  // ---- Wake points --------------------------------------------------------------------
  function writeWake(v, e) {
    const U = ctx.systems?.world?.terrain?.material?.uniforms;
    const pts = U?.uWakePoints?.value;
    const specMode = !!U?.uWakeMound;
    // Point 0: the pile pushed ahead of the snout.
    const fx = S[ROW];
    const fz = S[ROW + 2];
    const mound0 = 0.8 * RK * speed01(v) * sstep(0.2, 0.5, e);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const put = (k, x, z, r, str, berm, mound) => {
      if (pts) {
        if (specMode) {
          pts[k].set(x, z, r, berm);
          U.uWakeMound.value[k] = mound;
        } else {
          pts[k].set(x, z, Math.abs(str) > 0.01 ? r : 0, str);
        }
      }
      wakeState[k * 4] = x;
      wakeState[k * 4 + 1] = z;
      wakeState[k * 4 + 2] = !specMode && Math.abs(str) > 0.01 ? r : 0;
      wakeState[k * 4 + 3] = str;
      if (r > 0) {
        minX = Math.min(minX, x - 3 * r); maxX = Math.max(maxX, x + 3 * r);
        minZ = Math.min(minZ, z - 3 * r); maxZ = Math.max(maxZ, z + 3 * r);
      }
    };
    // Point 0: the bow swell pushed ahead of the head.
    const bow = bowSwell(v, e);
    const fl = Math.hypot(fx, fz) || 1;
    put(0, nx(0) + (fx / fl) * BOW.AHEAD, nz(0) + (fz / fl) * BOW.AHEAD, bow.radius, Math.max(bow.strength, mound0), 0, bow.strength);
    // Points 1, 2: troughs beside the neck, where the sand slumps back behind the bow.
    {
      const i = sampleNode(TROUGH.S);
      nodeRight(i, right);
      const rl = Math.hypot(right.x, right.z) || 1;
      const hw = (sandLineHalfWidth(nR(i), nSand(i) - ny(i)) || nR(i)) + TROUGH.OUT;
      const depth = -TROUGH.DEPTH * sstep(4, WORM.V_CRUISE, v) * (0.6 + 0.4 * speed01(v));
      put(1, nx(i) + (right.x / rl) * hw, nz(i) + (right.z / rl) * hw, TROUGH.RADIUS, depth, 0, 0);
      put(2, nx(i) - (right.x / rl) * hw, nz(i) - (right.z / rl) * hw, TROUGH.RADIUS, depth, 0, 0);
    }
    for (let k = 0; k < WAKE_S.length; k++) {
      const i = sampleNode(WAKE_S[k]);
      const R = nR(i);
      // Emergence of a station from its height above the sand (matches the sim's yc rule).
      const ei = Math.min(1, Math.max(-0.3, ((ny(i) - nSand(i)) / (0.94 * R) + 1) * 0.5));
      const w = wakeShape(R, Math.min(ei, nE(i) || ei), v);
      put(k + 3, nx(i), nz(i), specMode ? 1.06 * R : w.radius, w.strength, w.berm, w.mound);
    }
    if (specMode) {
      if (U.uWakeCount) U.uWakeCount.value = 16;
      if (U.uWakeBounds) U.uWakeBounds.value.set((minX + maxX) / 2, (minZ + maxZ) / 2, Math.hypot(maxX - minX, maxZ - minZ) / 2);
    }
  }

  function clearWake() {
    const U = ctx.systems?.world?.terrain?.material?.uniforms;
    const pts = U?.uWakePoints?.value;
    if (pts) for (const p of pts) p.set(0, 0, 0, 0);
    if (U?.uWakeCount) U.uWakeCount.value = 0;
    wakeState.fill(0);
  }

  // ---- Far shadow ------------------------------------------------------------------------
  /** Per section: does it throw any far shadow. */
  const fsRow = new Uint8Array(FS_N);
  /**
   * Project the silhouette of sections n0, n0 + step, ... along the sun onto the sand. A section well inside the
   * sun's own shadow maps draws nothing here, so its ground is not looked up either.
   * @param {number} n0 @param {number} step
   * @returns {boolean} anything drawn
   */
  function rebuildFarShadow(n0, step) {
    const sun = world.sunDir;
    if (!sun || sun.y < 0.03) return false;
    const sky = ctx.systems?.world?.sky;
    const cas = sky?.cascades;
    const lights = cas?.lights;
    const sizes = cas?.sizes;
    let H = 0;
    if (lights && sizes && sizes.length) {
      const L = lights[sizes.length - 1];
      H = sizes[sizes.length - 1];
      fsLight.dir.copy(L.position).sub(L.target.position).normalize();
      fsLight.right.crossVectors(Y_UP, fsLight.dir);
      if (fsLight.right.lengthSq() < 1e-6) fsLight.right.set(1, 0, 0);
      fsLight.right.normalize();
      fsLight.up.crossVectors(fsLight.dir, fsLight.right);
      fsLight.c.copy(L.target.position);
    }
    const strength = (lights?.[0]?.shadow?.intensity ?? 0.85) * 0.6 * sstep(0.03, 0.12, sun.y);
    const fsh = farShadow();
    const lx = -sun.x;
    const ly = -sun.y;
    const lz = -sun.z;
    const project = (qx, qy, qz, out) => {
      // Two steps onto the terrain under the projected point.
      let t = (qy - world.heightAt(qx, qz)) / -ly;
      for (let k = 0; k < 2; k++) {
        const px = qx + lx * t;
        const pz = qz + lz * t;
        t = (qy - (world.heightAt(px, pz) + wakeHeightAt(px, pz))) / -ly;
      }
      out.x = qx + lx * Math.max(0, t);
      out.z = qz + lz * Math.max(0, t);
      return out;
    };
    const A = { x: 0, z: 0 };
    const B = { x: 0, z: 0 };
    for (let n = n0; n < FS_N; n += step) {
      const i = Math.min(SPINE_NODES - 1, n * FS_STEP);
      fsRow[n] = 0;
      if (H > 0) {
        // Seen along the light, a point and its shadow are in one place: the section's own place
        // says whether its shadow, and that of the sections beside it, falls inside the maps.
        const dx = nx(i) - fsLight.c.x, dy = ny(i) - fsLight.c.y, dz = nz(i) - fsLight.c.z;
        const m = Math.max(Math.abs(dx * fsLight.right.x + dy * fsLight.right.y + dz * fsLight.right.z), Math.abs(dx * fsLight.up.x + dy * fsLight.up.y + dz * fsLight.up.z));
        if (m + 1.3 * nR(i) + FS_CLEAR < 0.86 * H) {
          for (let a = 0; a < FS_ACROSS; a++) {
            const o = n * FS_ACROSS + a;
            fsPos[o * 3] = nx(i);
            fsPos[o * 3 + 1] = nSand(i);
            fsPos[o * 3 + 2] = nz(i);
            fsShade[o] = 0;
          }
          continue;
        }
      }
      const fxn = S[ROW + i * 4], fyn = S[ROW + i * 4 + 1], fzn = S[ROW + i * 4 + 2];
      // Light component across the body, then the silhouette direction (perpendicular to f
      // and to it).
      const ld = lx * fxn + ly * fyn + lz * fzn;
      const px = lx - ld * fxn, py = ly - ld * fyn, pz = lz - ld * fzn;
      let tx = fyn * pz - fzn * py;
      let ty = fzn * px - fxn * pz;
      let tz = fxn * py - fyn * px;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      const Rn = nR(i);
      const sand = nSand(i);
      const cx = nx(i), cy = ny(i), cz = nz(i);
      const hw = sandLineHalfWidth(Rn, sand - cy);
      nodeRight(i, right);
      const rl = Math.hypot(right.x, right.z) || 1;
      // Each tangent point: projected if above the sand, else the flank sand line on its side.
      const edge = (sg, out) => {
        const qx = cx + tx * Rn * sg, qy = cy + ty * Rn * sg, qz = cz + tz * Rn * sg;
        if (qy > sand + 0.2) return project(qx, qy, qz, out);
        const side = Math.sign((qx - cx) * right.x + (qz - cz) * right.z) || sg;
        out.x = cx + (right.x / rl) * hw * side;
        out.z = cz + (right.z / rl) * hw * side;
        return out;
      };
      edge(1, A);
      edge(-1, B);
      const top = cy + 0.94 * Rn > sand + 0.5;
      const lit = fsh ? fsh.sampleAt((A.x + B.x) / 2, sand, (A.z + B.z) / 2) : 1;
      const endFade = sstep(0, 3, n) * (1 - sstep(FS_N - 4, FS_N - 1, n));
      for (let a = 0; a < FS_ACROSS; a++) {
        const k = a / (FS_ACROSS - 1);
        const x = A.x + (B.x - A.x) * k;
        const z = A.z + (B.z - A.z) * k;
        const o = n * FS_ACROSS + a;
        const y = world.heightAt(x, z) + wakeHeightAt(x, z) + 0.12;
        fsPos[o * 3] = x;
        fsPos[o * 3 + 1] = y;
        fsPos[o * 3 + 2] = z;
        let cover = 0;
        if (H > 0) {
          const dx = x - fsLight.c.x, dy = y - fsLight.c.y, dz = z - fsLight.c.z;
          const m = Math.max(Math.abs(dx * fsLight.right.x + dy * fsLight.right.y + dz * fsLight.right.z), Math.abs(dx * fsLight.up.x + dy * fsLight.up.y + dz * fsLight.up.z));
          cover = 1 - sstep(0.86 * H, 0.97 * H, m);
        }
        const dist = Math.hypot(x - camera.position.x, z - camera.position.z);
        const sh = top ? strength * FS_PROFILE[a] * endFade * lit * (1 - cover) * (1 - sstep(1500, 3200, dist)) : 0;
        fsShade[o] = sh;
        if (sh > 0.01) fsRow[n] = 1;
      }
    }
    fsGeo.attributes.position.needsUpdate = true;
    fsGeo.attributes.aShade.needsUpdate = true;
    return fsRow.includes(1);
  }

  // ---- Simulation and upload -------------------------------------------------------------
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const camFwd = new THREE.Vector3();
  function stepParticles(dt) {
    const wx = world.wind.dir.x * world.wind.strength * 6;
    const wz = world.wind.dir.y * world.wind.strength * 6;
    const L = pu.list;
    for (let i = 0; i < puffAlive; i++) {
      pu.age[i] += dt;
      if (pu.age[i] >= pu.life[i]) {
        const j = --puffAlive;
        for (let a = 0; a < L.length; a++) L[a][i] = L[a][j];
        i--;
        continue;
      }
      const k = Math.exp(-pu.drag[i] * dt);
      pu.vx[i] = wx + (pu.vx[i] - wx) * k;
      pu.vz[i] = wz + (pu.vz[i] - wz) * k;
      pu.vy[i] = pu.vy[i] * k + pu.lift[i] * dt * 4;
      pu.x[i] += pu.vx[i] * dt;
      pu.y[i] += pu.vy[i] * dt;
      pu.z[i] += pu.vz[i] * dt;
      const low = pu.gy[i] + 0.3 + 0.16 * pu.asp[i] * pu.s0[i];
      if (pu.y[i] < low) pu.y[i] = low;
      pu.rot[i] += pu.spin[i] * dt;
    }
    const G = gr.list;
    for (let i = 0; i < grainAlive; i++) {
      gr.age[i] += dt;
      if (gr.age[i] >= gr.life[i] || gr.y[i] < gr.floor[i]) {
        const j = --grainAlive;
        for (let a = 0; a < G.length; a++) G[a][i] = G[a][j];
        i--;
        continue;
      }
      const k = Math.exp(-gr.drag[i] * dt);
      gr.vx[i] *= k;
      gr.vz[i] *= k;
      gr.vy[i] = gr.vy[i] * k + gr.grav[i] * dt;
      gr.x[i] += gr.vx[i] * dt;
      gr.y[i] += gr.vy[i] * dt;
      gr.z[i] += gr.vz[i] * dt;
    }
  }

  const puffSize = (i) => {
    const t = pu.age[i] / pu.life[i];
    return pu.s0[i] + (pu.s1[i] - pu.s0[i]) * Math.sqrt(t);
  };
  const puffAlpha = (i) => {
    const t = pu.age[i] / pu.life[i];
    return pu.a[i] * Math.min(1, t * 8) * (1 - sstep(0.6, 1, t));
  };

  /**
   * Cloud self-shadow: opacity accumulated toward the sun over the other puffs (each puff
   * a soft disc of its radius). Refreshed every other frame.
   */
  function computeShadows(sun) {
    const n = puffAlive;
    for (let i = 0; i < n; i++) {
      let occ = 0;
      const xi = pu.x[i], yi = pu.y[i], zi = pu.z[i];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = pu.x[j] - xi, dy = pu.y[j] - yi, dz = pu.z[j] - zi;
        const t = dx * sun.x + dy * sun.y + dz * sun.z;
        if (t <= 0) continue;
        const rj = 0.45 * puffSize(j);
        const p2 = dx * dx + dy * dy + dz * dz - t * t;
        if (p2 >= rj * rj) continue;
        occ += puffAlpha(j) * (1 - p2 / (rj * rj)) * 0.9;
        if (occ > 3) break;
      }
      pu.shadow[i] = occ;
    }
  }

  /** Fraction of puff i's centre that sits inside the body (fades dust clipping the hull). */
  function bodyOverlap(i) {
    if (!lastSpine) return 0;
    let best = 0;
    for (let n = 0; n < SPINE_NODES; n += 3) {
      const dx = pu.x[i] - S[n * 4], dy = pu.y[i] - S[n * 4 + 1], dz = pu.z[i] - S[n * 4 + 2];
      const R = S[n * 4 + 3];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      best = Math.max(best, 1 - sstep(0.45 * R, 0.9 * R, d));
    }
    return best;
  }

  /** Share of the sun the body itself takes from a point (0 open .. 1 behind the animal). */
  function hullShade(x, y, z, sun) {
    if (!lastSpine) return 0;
    let best = 0;
    for (let n = 0; n < SPINE_NODES; n += 8) {
      const dx = S[n * 4] - x, dy = S[n * 4 + 1] - y, dz = S[n * 4 + 2] - z;
      const t = dx * sun.x + dy * sun.y + dz * sun.z;
      if (t <= 0) continue;
      const R = S[n * 4 + 3];
      const d2 = dx * dx + dy * dy + dz * dz - t * t;
      if (d2 > 1.7 * R * R) continue;
      best = Math.max(best, 1 - sstep(0.8 * R, 1.25 * R, Math.sqrt(d2)));
      if (best > 0.98) break;
    }
    return best;
  }

  /** The body's shadow on the dust, a share of the pool each frame; new dust starts right. */
  function shadeByHull(sun) {
    const day = sstep(0, 0.06, sun.y);
    const step = (pool, alive, every) => {
      for (let i = 0; i < alive; i++) {
        const fresh = pool.age[i] < 0.06;
        if (!fresh && (i + frame) % every) continue;
        const k = day > 0 ? day * hullShade(pool.x[i], pool.y[i], pool.z[i], sun) : 0;
        pool.dark[i] = fresh ? k : pool.dark[i] + (k - pool.dark[i]) * 0.6;
      }
    };
    step(pu, puffAlive, 6);
    step(gr, grainAlive, 12);
  }

  function upload() {
    camera.matrixWorld.extractBasis(camRight, camUp, camFwd);
    const sun = world.sunDir;
    if (frame % 2 === 0) computeShadows(sun);
    shadeByHull(sun);
    // Sort puffs back to front (insertion sort: order is coherent frame to frame).
    for (let i = 0; i < puffAlive; i++) {
      pu.depth[i] = (pu.x[i] - camera.position.x) * camFwd.x + (pu.y[i] - camera.position.y) * camFwd.y + (pu.z[i] - camera.position.z) * camFwd.z;
      pu.order[i] = i;
    }
    for (let i = 1; i < puffAlive; i++) {
      const o = pu.order[i];
      const d = pu.depth[o];
      let j = i - 1;
      while (j >= 0 && pu.depth[pu.order[j]] < d) {
        pu.order[j + 1] = pu.order[j];
        j--;
      }
      pu.order[j + 1] = o;
    }
    const P = pPos.array;
    const C = pCol.array;
    const M = pMisc.array;
    for (let n = 0; n < puffAlive; n++) {
      const i = pu.order[n];
      const t = pu.age[i] / pu.life[i];
      P[n * 4] = pu.x[i];
      P[n * 4 + 1] = pu.y[i];
      P[n * 4 + 2] = pu.z[i];
      P[n * 4 + 3] = puffSize(i);
      C[n * 4] = pu.r[i];
      C[n * 4 + 1] = pu.g[i];
      C[n * 4 + 2] = pu.b[i];
      // High dust thins out; dust inside the hull fades.
      const hgt = pu.y[i] - pu.gy[i];
      const thin = pu.thin[i] === 2 ? 1 - 0.5 * sstep(40, 110, hgt) : pu.thin[i] ? 1 - 0.55 * sstep(22, 50, hgt) : 1 - 0.6 * sstep(9, 22, hgt);
      C[n * 4 + 3] = puffAlpha(i) * thin * (1 - 0.85 * bodyOverlap(i));
      // Self-shadow: 1 on the sun side (floored at 0.6 for lone puffs), down to 0.3 deep in.
      let shade = Math.max(0.3, Math.exp(-0.55 * pu.shadow[i]));
      if (pu.shadow[i] < 0.4) shade = Math.max(0.6, shade);
      shade *= 0.85 + 0.15 * sstep(0, 12, hgt);
      shade *= 1 - 0.86 * pu.dark[i];
      M[n * 4] = pu.rot[i];
      M[n * 4 + 1] = Math.round(pu.asp[i] * 16) + Math.min(0.996, t);
      M[n * 4 + 2] = shade;
      M[n * 4 + 3] = pu.gy[i];
    }
    puffGeo.instanceCount = puffAlive;
    if (puffAlive) {
      for (const at of [pPos, pCol, pMisc]) {
        at.clearUpdateRanges();
        at.addUpdateRange(0, puffAlive * 4);
        at.needsUpdate = true;
      }
    }
    const GP = gPos.array;
    const GV = gVel.array;
    const GC = gCol.array;
    const GM = gMisc.array;
    for (let i = 0; i < grainAlive; i++) {
      const t = gr.age[i] / gr.life[i];
      GP[i * 4] = gr.x[i];
      GP[i * 4 + 1] = gr.y[i];
      GP[i * 4 + 2] = gr.z[i];
      GP[i * 4 + 3] = gr.w[i];
      GV[i * 4] = gr.vx[i];
      GV[i * 4 + 1] = gr.vy[i];
      GV[i * 4 + 2] = gr.vz[i];
      GV[i * 4 + 3] = gr.sheet[i] ? 0.16 : 0.06;
      const sh = gr.shade[i] * (1 - 0.7 * gr.dark[i]);
      GC[i * 4] = sandCol.r * sh;
      GC[i * 4 + 1] = sandCol.g * sh;
      GC[i * 4 + 2] = sandCol.b * sh;
      GC[i * 4 + 3] = gr.a[i] * (1 - sstep(0.75, 1, t)) * Math.min(1, t * 10 + 0.3);
      GM[i * 2] = gr.seed[i];
      GM[i * 2 + 1] = gr.sheet[i];
    }
    grainGeo.instanceCount = grainAlive;
    if (grainAlive) {
      for (const at of [gPos, gVel, gCol, gMisc]) {
        at.clearUpdateRanges();
        at.addUpdateRange(0, grainAlive * at.itemSize);
        at.needsUpdate = true;
      }
    }
    puffMesh.visible = puffAlive > 0;
    grainMesh.visible = grainAlive > 0;

    shared.uCamRight.value.copy(camRight);
    shared.uCamUp.value.copy(camUp);
    shared.uSunDir.value.copy(sun);
    shared.uSunCol.value.copy(world.sunColor);
    shared.uGround.value.copy(sandCol);
    shared.uTime.value = clock;
    const hemi = ctx.systems?.world?.sky?.hemi;
    if (hemi) shared.uSky.value.copy(hemi.color).multiplyScalar(hemi.intensity * (1 + 1.4 * (1 - sstep(-0.05, 0.12, sun.y)))); // by night dust is lit by the sky alone, like the sand under it
  }

  return {
    burst,
    /**
     * Per-frame update.
     * @param {number} dt @param {number} t
     * @param {FxSource|null} [src]  omit while the Waker is absent: live particles finish
     */
    update(dt, _t, src) {
      clock += dt;
      frame++;
      const t = clock;
      ensureTypes();
      if (src && src.spine && visible) {
        S = src.spine;
        lastSpine = src.spine;
        const v = src.speed || 0;
        const e = src.emergence ?? 0.5;
        const s01 = speed01(v);
        const fx = S[ROW];
        const fz = S[ROW + 2];
        const fl = Math.hypot(fx, fz) || 1;
        const hfx = fx / fl;
        const hfz = fz / fl;
        headVX = src.velocity ? src.velocity.x : hfx * v;
        headVZ = src.velocity ? src.velocity.z : hfz * v;
        // The dust and the grains take the colour of the sand under the head (4 times a second).
        if (t - sandColAt > 0.25 || t < sandColAt) {
          sandColAt = t;
          groundSandAt(S[0], S[2], SAND_BASE, sandCol);
        }
        // Shedding: high for 6 s after emergence rises through 0.3, and during a breach.
        if (lastE < 0.3 && e >= 0.3) shed = 1;
        shed = Math.max(0.15, shed * Math.exp(-dt / 2.5));
        if (src.phase === 'breach') shed = 1;
        lastE = e;
        const windX = world.wind.dir.x * world.wind.strength;
        const windZ = world.wind.dir.y * world.wind.strength;

        // Wake first: every emitter and the skirt sit on the lifted sand.
        writeWake(v, e);
        if (v > 1 && e > 0.05) {
          emitBow(dt, v, e, s01, hfx, hfz);
          emitFlank(dt, v, s01, hfx, hfz);
        }
        // Sand pours off the back as it surfaces: along most of the body while shedding.
        if (e > 0.25) emitShed(dt, 260 * shed * (0.3 + 0.7 * s01 + (src.rearing ? 1 : 0)), lerpN(60 * LK, 0.75 * WORM.LENGTH, shed), headVX, headVZ);
        if (v > 4) emitPlume(dt, src.surging ? 1 : 0, src.phase === 'approach', windX, windZ, v);
        // Sand spilling off the lips while they part (and while sand is still on them).
        if (src.lipRim && (src.jaw ?? 0) > 0.11) emitLipSpill(dt, 1.5 * Math.min(2, Math.max(0, src.jawRate || 0)) + 0.6 * (src.lipSand ?? 0), src.lipRim, headVX, headVZ);
        if (e < 0.35 && v > 6) emitFront(dt, v, hfx, hfz);
        if (e < 0.3 && v > 2) emitCrest(dt, e, v, hfx, hfz);
        if (src.rearing) emitRear(dt, src.rearing, windX, windZ);
        furrow.update(dt, src);
        if (hideU) {
          if (hideU.uBank) hideU.uBank.value = furrow.bank;
          if (hideU.uShed) hideU.uShed.value = Math.min(1, 1.25 * (shed - 0.15) + 0.12 * s01);
        }
        lastSpeed = v;
      } else {
        furrow.update(dt, null);
        if (lastSpine) {
          clearWake();
          lastSpine = null;
        }
      }
      // The far shadow lies beyond the cascades: on Low and Medium it can lag a frame or two, a
      // third or half of it each frame (all of it every third frame was a beat of 5 ms and more).
      if (!(src && src.spine && visible)) fsOn = fsWhole = false;
      else {
        const every = fsWhole ? FS_EVERY[preset] : 1;
        fsOn = rebuildFarShadow(frame % every, every);
        fsWhole = true;
      }
      fsMesh.visible = fsOn;
      stepParticles(dt);
      upload();
    },
    /** Kill every live particle and the trail (for example after `remove()` or a respawn). */
    reset() {
      puffAlive = 0;
      grainAlive = 0;
      furrow.reset();
      fsMesh.visible = false;
      shed = 0.15;
      clearWake();
      upload();
    },
    /** Show or hide every effect (wake points are cleared while hidden). */
    setVisible(v) {
      visible = v;
      furrow.setVisible(v);
      if (!v) {
        clearWake();
        fsMesh.visible = false;
      }
    },
    /** Live particles in the Waker's own layers. */
    get count() {
      return puffAlive + grainAlive;
    },
    /** Live dust puffs, and the pool size. */
    get puffs() {
      return { alive: puffAlive, capacity: PN, steadyCap };
    },
    /** Last speed handed in (m/s). */
    get speed() {
      return lastSpeed;
    },
    /** The ploughed furrow (wormFurrow.js), for checks. */
    furrow,
    dispose() {
      offBreach();
      offLand();
      offCollide();
      offQuality();
      clearWake();
      scene.remove(puffMesh, grainMesh, fsMesh);
      furrow.dispose();
      fsGeo.dispose();
      fsMat.dispose();
      puffGeo.dispose();
      grainGeo.dispose();
      puffMat.dispose();
      grainMat.dispose();
      noiseTex.dispose();
    },
  };
}

/**
 * @typedef {Object} WakerFx
 * @property {(dt: number, t: number, src?: FxSource|null) => void} update
 * @property {(kind: 'breach'|'land'|'collide', intensity?: number) => {requested: number, spawned: number}} burst
 * @property {() => void} reset
 * @property {(v: boolean) => void} setVisible
 * @property {number} count
 * @property {{alive: number, capacity: number, steadyCap: number}} puffs
 * @property {number} speed
 * @property {ReturnType<typeof createFurrow>} furrow
 * @property {() => void} dispose
 */
