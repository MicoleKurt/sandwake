/**
 * The ploughed furrow: one mesh of real sand relief where the Waker meets the desert. A bow heap
 * round the lips, sand banked up the flanks, a ragged berm either side, and behind the tail a
 * churned floor between two walls that slump and fade.
 *
 * The mesh is fixed to the ground, not to the animal. Every STEP metres of travel one station (a
 * row of points across the path, with the terrain height under each) is laid ahead of the lips
 * into a ring buffer; only that row is uploaded. The vertex shader raises the sand from there:
 * it looks up where the hull is beside each point (the same spine texture the hide bends by)
 * and adds a profile that depends on the distance to it, so the sand always leans on the
 * flank, however the body slithers, and nothing is rebuilt on the CPU.
 *
 * The sand itself is the terrain's own shader (interface I2, `terrain.look`), with the ground's
 * look sampled per station, so it matches the desert it was ploughed from.
 * @module worm/wormFurrow
 */
import * as THREE from 'three';
import { WORM } from './wormSim.js';
import { SPINE_NODES, SPINE_DS, presetOf } from './wormMaterial.js';

const ROW = SPINE_NODES * 4;

/** Furrow numbers, metres unless noted. */
export const FURROW = Object.freeze({
  /** Travel between stations. */
  STEP: 2,
  /** Stations kept: the body plus about 340 m behind it. */
  COUNT: 400,
  /** How far ahead of the snout stations are laid. */
  AHEAD: 24,
  /** Points across, to the right of the path (mirrored to the left). */
  LAT: {
    low: [0, 9, 15, 18.5, 21.5, 24.5, 28, 33, 40],
    medium: [0, 8, 14, 17, 19.5, 21.5, 23.5, 25.5, 28, 32, 40],
    high: [0, 6, 11, 14.5, 17, 19, 20.7, 22.3, 24, 25.7, 27.6, 30, 33.5, 40],
  },
  /** Half-width of the trench the trunk leaves. */
  TRENCH: 1.06 * WORM.R_TRUNK * 0.99,
  /** The round of the lips at the sand line: it closes over this length ahead of s = 10. */
  NOSE_S: 10,
  NOSE_LEN: 16.5,
  /** Bank leaning on the hull: height at rest and what cruise adds; its slope. */
  BANK: [0.25, 1.05],
  BANK_SLOPE: 0.6,
  /** Berm: crest height at rest, added at cruise, added round the bow; distance out. */
  BERM: [0.4, 1.15, 1.1],
  BERM_OUT: [5, 3.6],
  BERM_IN: 0.56,
  BERM_FALL: 0.42,
  /** Sand fades into the ripples between these distances from the hull. */
  TOE: [9.5, 14],
  /** Round the Caller on foot the strip clears between these distances: he stands on the plain
   *  sand, and his feet, prints and shadow lie on it, under the strip. */
  CLEAR: [1.6, 5],
  /** Seconds for an abandoned berm to slump to half, and to be gone. */
  SLUMP_T: 24,
  GONE_T: 120,
  /** Track laid behind the tail when a strip starts with the animal already under way. */
  PREFILL: 240,
  /** Stations sampled per frame when a whole strip has to be laid at once. */
  FILL: 12,
});
const f1 = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Speed to furrow strength: 0 at rest, 1 at cruise, 1.25 at a full surge. */
export function furrowAmp(v) {
  return sstep(1, WORM.V_CRUISE, v) + 0.25 * sstep(WORM.V_CRUISE, WORM.V_SURGE, v);
}

/** Share of its height a berm keeps t seconds after the tail has passed. */
export function furrowSlump(t) {
  const u = Math.max(0, t);
  return (1 / (1 + u / FURROW.SLUMP_T)) * (1 - sstep(FURROW.GONE_T * 0.7, FURROW.GONE_T, u));
}

/**
 * Sand height above the ground at distance d from the hull (JS twin of the shader's fwProfile).
 * @param {number} dw metres from the live hull (negative under it): the bank leans on this
 * @param {number} db metres from the trench edge: the berm stands on this
 * @param {number} amp furrowAmp @param {number} bow 0 beside the trunk .. 1 round the lips
 * @param {number} nA @param {number} nB broad and fine noise, 0..1
 * @param {number} [wedge] 0..1, is there a hull here at all
 */
export function furrowProfile(dw, db, amp, bow, nA, nB, wedge = 1) {
  const F = FURROW;
  const bank = (F.BANK[0] + F.BANK[1] * amp) * (0.75 + 0.5 * nB) * wedge - F.BANK_SLOPE * Math.max(dw, 0);
  const hb = (F.BERM[0] + F.BERM[1] * amp + F.BERM[2] * bow * amp) * (0.55 + 0.9 * nA);
  const dc = F.BERM_OUT[0] + (F.BERM_OUT[1] - F.BERM_OUT[0]) * bow + 3 * (nB - 0.5);
  const x = db - dc;
  const berm = hb - (x < 0 ? F.BERM_IN : F.BERM_FALL) * (Math.sqrt(x * x + 0.5) - 0.707);
  const a = Math.max(bank, 0);
  const b = Math.max(berm, 0);
  const h = clamp01(0.5 + (0.5 * (a - b)) / 0.6);
  return b + (a - b) * h + 0.6 * h * (1 - h) * Math.min(1, (a + b) / 0.6);
}

const VERT_PARS = /* glsl */ `
attribute vec2 aGrad;
attribute vec4 aSt;
attribute vec4 aLk;
attribute vec4 aLn;
uniform highp sampler2D tSpine;
uniform sampler2D tFwNoise;
uniform vec3 uFwHead;
uniform float uFwD;
uniform float uFwAmp;
uniform float uFwV;
uniform float uFwGone;
uniform vec3 uFwCaller;
varying vec4 vFw;
// Hull beside arc s: centre xz, right xz, half-width at the sand line, contact 0..1.
void fwHull( float s, out vec2 c, out vec2 r, out float hw, out float con ) {
	float x = clamp( s / ${f1(SPINE_DS)}, 0.0, ${f1(SPINE_NODES - 1.001)} );
	int i = int( x ); float k = x - float( i );
	vec4 a = mix( texelFetch( tSpine, ivec2( i, 0 ), 0 ), texelFetch( tSpine, ivec2( i + 1, 0 ), 0 ), k );
	vec4 b = mix( texelFetch( tSpine, ivec2( i, 1 ), 0 ), texelFetch( tSpine, ivec2( i + 1, 1 ), 0 ), k );
	vec2 f = normalize( b.xz + vec2( 1e-5, 0.0 ) );
	r = vec2( - f.y, f.x );
	c = a.xz + uFwHead.xz - f * ( s - clamp( s, 0.0, ${f1(WORM.LENGTH)} ) );
	float q = ( b.w - a.y ) / ( 0.94 * a.w );
	hw = 1.06 * a.w * sqrt( max( 1.0 - q * q, 0.0 ) );
	con = smoothstep( -1.08, -0.78, q ) * ( 1.0 - smoothstep( 0.8, 1.02, q ) );
}
float fwDw = 0.0;
float fwProfile( float dw, float db, float amp, float bow, float nA, float nB, float wedge ) {
	float bank = ( ${f1(FURROW.BANK[0])} + ${f1(FURROW.BANK[1])} * amp ) * ( 0.75 + 0.5 * nB ) * wedge - ${f1(FURROW.BANK_SLOPE)} * max( dw, 0.0 );
	float hb = ( ${f1(FURROW.BERM[0])} + ${f1(FURROW.BERM[1])} * amp + ${f1(FURROW.BERM[2])} * bow * amp ) * ( 0.55 + 0.9 * nA );
	float x = db - ( ${f1(FURROW.BERM_OUT[0])} + ( ${f1(FURROW.BERM_OUT[1] - FURROW.BERM_OUT[0])} ) * bow + 3.0 * ( nB - 0.5 ) );
	float berm = hb - ( x < 0.0 ? ${f1(FURROW.BERM_IN)} : ${f1(FURROW.BERM_FALL)} ) * ( sqrt( x * x + 0.5 ) - 0.707 );
	float a = max( bank, 0.0 ), b = max( berm, 0.0 );
	float h = clamp( 0.5 + 0.5 * ( a - b ) / 0.6, 0.0, 1.0 );
	return mix( b, a, h ) + 0.6 * h * ( 1.0 - h ) * min( 1.0, ( a + b ) / 0.6 );
}
// Sand raised at ground point p, s metres behind the snout along the path.
// out: x distance from the hull, y share of the berm left, z contact.
float fwHeight( vec2 p, float s, vec2 c, vec2 r, float hw, float con, out vec3 info ) {
	float lat = abs( dot( p - c, r ) );
	float n31 = textureLod( tFwNoise, p / 31.0, 3.7 ).r;
	float n9 = textureLod( tFwNoise, p / 19.0 + 0.37, 4.2 ).g;
	float nA = clamp( 0.5 + 1.9 * ( n31 - 0.5 ) + 0.7 * ( n9 - 0.5 ), 0.0, 1.0 );
	float nB = clamp( 0.5 + 1.8 * ( n9 - 0.5 ), 0.0, 1.0 );
	// Round the lips the outline closes in an ellipse.
	float fr = max( ${f1(FURROW.NOSE_S)} - s, 0.0 ) / ${f1(FURROW.NOSE_LEN)};
	float dw = lat - hw;
	if ( fr > 0.0 && hw > 0.5 ) {
		float e = length( vec2( lat / hw, fr ) );
		dw = ( e - 1.0 ) * mix( hw, ${f1(FURROW.NOSE_LEN)}, fr / max( e, 1e-3 ) );
	}
	float live = 1.0 - smoothstep( ${f1(WORM.LENGTH - 6)}, ${f1(WORM.LENGTH + 4)}, s );
	float trail = smoothstep( 90.0, 140.0, s );
	float db = mix( dw, lat - ${f1(FURROW.TRENCH)}, trail );
	// Distance from the live hull, or clear of it where there is none.
	fwDw = mix( 9.0, dw, step( 0.4, live * con ) );
	float bow = smoothstep( 26.0, 4.0, s );
	float amp = mix( uFwAmp, aSt.z, smoothstep( 14.0, 70.0, s ) );
	float t = max( 0.0, s - ${f1(WORM.LENGTH)} ) / max( uFwV, 6.0 ) + uFwGone;
	float keep = ( 1.0 / ( 1.0 + t / ${f1(FURROW.SLUMP_T)} ) ) * ( 1.0 - smoothstep( ${f1(FURROW.GONE_T * 0.7)}, ${f1(FURROW.GONE_T)}, t ) );
	float touch = mix( con, 1.0, max( trail, 1.0 - live ) );
	float h = fwProfile( dw, db, amp, bow, nA, nB, live * con ) * keep * touch;
	// The trench floor is churned, not flat.
	h += ( 1.0 - smoothstep( -2.0, 1.0, db ) ) * trail * ( 0.32 * n9 + 0.1 ) * keep;
	// It eases down round the Caller, who walks on the plain ground.
	float near = smoothstep( 2.5, 8.0, distance( p, uFwCaller.xy ) );
	h *= mix( 1.0, 0.12 + 0.88 * near, uFwCaller.z );
	float toe = ${f1(FURROW.TOE[1])} + 7.0 * ( n9 - 0.5 ) + 4.0 * ( n31 - 0.5 );
	info = vec3( db, keep * touch, 1.0 - smoothstep( toe - 3.6, toe, db ) );
	return h;
}
vec3 fwVertex( out vec3 n ) {
	vec3 p = position;
	float s = uFwD - aSt.x;
	vec2 c, r; float hw, con;
	fwHull( s, c, r, hw, con );
	vec3 info, i2;
	float h = fwHeight( p.xz, s, c, r, hw, con, info );
	float hull = fwDw;
	vec2 f = vec2( r.y, - r.x );
	float hr = fwHeight( p.xz + r * 0.6, s, c, r, hw, con, i2 );
	float hf = fwHeight( p.xz + f * 1.2, s - 1.2, c + f * 1.2, r, hw, con, i2 );
	vec2 g = aGrad + r * ( hr - h ) / 0.6 + f * ( hf - h ) / 1.2;
	float wk = 0.0;
	for ( int i = 0; i < 16; i ++ ) {
		vec4 wp = uWakePoints[ i ];
		if ( wp.z > 0.0 ) {
			vec2 d = p.xz - wp.xy;
			float inv = 1.0 / ( wp.z * wp.z );
			float e = exp( -2.0 * dot( d, d ) * inv ) * wp.w;
			wk += e; g += e * ( -4.0 * inv ) * d;
		}
	}
	n = normalize( vec3( - g.x, 1.0, - g.y ) );
	// aSt.w: 1 once the row has its ground heights; the two ends of the strip fade out.
	float ends = smoothstep( ${f1(-FURROW.AHEAD + 1)}, ${f1(-FURROW.AHEAD + 8)}, s ) * ( 1.0 - smoothstep( ${f1((FURROW.COUNT - 14) * FURROW.STEP - FURROW.AHEAD - 30)}, ${f1((FURROW.COUNT - 14) * FURROW.STEP - FURROW.AHEAD)}, s ) );
	float a = info.z * smoothstep( 0.02, 0.3, info.y ) * ends * aSt.w;
	vFw = vec4( info.x, info.y, a, hull );
	p.y += wk + h * ends * aSt.w + 0.07;
	return p;
}
`;

const FRAG_PARS = /* glsl */ `
varying vec4 vFw;
uniform vec3 uFwCaller;
uniform sampler2D tFwNoise;
uniform float uFwAmp;
// Clods and grain runs: slope of the churned surface, metres per metre.
vec2 fwClods( vec2 p, float px, out float h ) {
	// Lumps at three sizes: the slope of soft noise, with some crisp-edged clods among them.
	float ka = 1.0 - smoothstep( 0.12, 0.6, px ), kb = 1.0 - smoothstep( 0.03, 0.16, px );
	vec2 q = p / 6.1, r = mat2( 0.8, 0.6, - 0.6, 0.8 ) * p / 1.9;
	const float ea = 0.016, eb = 0.012;
	#define FW_A( u ) ( texture2D( tFwNoise, u ).r )
	#define FW_B( n ) ( n + 0.1 * smoothstep( 0.5, 0.68, n ) )
	float a0 = FW_A( q ), b0 = texture2D( tFwNoise, r ).b, bx = texture2D( tFwNoise, r + vec2( eb, 0.0 ) ).b, by = texture2D( tFwNoise, r + vec2( 0.0, eb ) ).b;
	vec2 ga = vec2( FW_A( q + vec2( ea, 0.0 ) ) - a0, FW_A( q + vec2( 0.0, ea ) ) - a0 ) / ( ea * 6.1 );
	b0 = FW_B( b0 );
	vec2 gb = vec2( FW_B( bx ) - b0, FW_B( by ) - b0 ) / ( eb * 1.9 );
	gb = gb * mat2( 0.8, 0.6, - 0.6, 0.8 );
	h = ( a0 - 0.5 ) * ka + ( b0 - 0.55 ) * kb;
	return ga * 0.36 * ka + gb * 0.13 * kb;
}
`;

/** Replace that reports, rather than throws, when the terrain shader has moved on. */
function swap(src, from, to) {
  if (!src.includes(from)) {
    console.error(`[wormFurrow] terrain shader anchor not found: ${from.slice(0, 60)}`);
    return src;
  }
  return src.replace(from, () => to);
}

/**
 * Create the furrow.
 * @param {import('../main.js').Ctx} ctx
 * @param {{ uniforms?: Record<string, {value: any}>, noise: THREE.Texture }} o  the hide's shared
 *   uniforms (spine texture, bank height) and a tileable noise texture
 */
export function createFurrow(ctx, o) {
  const { scene, world } = ctx;
  const F = FURROW;
  const N = F.COUNT;
  let preset = presetOf(ctx.quality);
  const U = {
    tSpine: o.uniforms?.tSpine ?? { value: null },
    tFwNoise: { value: o.noise },
    uFwHead: { value: new THREE.Vector3() },
    uFwD: { value: 0 },
    uFwAmp: { value: 0 },
    uFwV: { value: WORM.V_CRUISE },
    uFwGone: { value: 0 },
    uFwCaller: { value: new THREE.Vector3() },
  };
  // ---- Stations (ring buffer) ----------------------------------------------------------------
  const st = { x: new Float32Array(N), z: new Float32Array(N), dx: new Float32Array(N), dz: new Float32Array(N), D: new Float64Array(N), amp: new Float32Array(N), todo: new Uint8Array(N) };
  let count = 0;
  let head = 0; // next slot
  let todo = 0;
  let lat = [];
  /** The next upload sends every row. */
  let whole = true;
  let A = 0;
  const geo = new THREE.BufferGeometry();
  /** @type {Record<string, THREE.BufferAttribute>} */
  let at = {};
  function alloc() {
    const right = F.LAT[preset === 'ultra' ? 'high' : preset];
    lat = [...right.slice(1).reverse().map((v) => -v), ...right];
    A = lat.length;
    geo.dispose();
    const mk = (k) => new THREE.BufferAttribute(new Float32Array(N * A * k), k).setUsage(THREE.DynamicDrawUsage);
    at = { position: mk(3), aGrad: mk(2), aSt: mk(4), aLk: mk(4), aLn: mk(4) };
    for (const k of Object.keys(at)) geo.setAttribute(k, at[k]);
    at.position.onUpload(() => (whole = false));
    whole = true;
    // The material needs a normal attribute to interpolate one; the shader replaces it.
    const nor = new Int8Array(N * A * 4);
    for (let i = 0; i < N * A; i++) nor[i * 4 + 1] = 127;
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
    // Two turns of the ring, so the live strip is always one run of the index.
    const idx = new Uint16Array(2 * N * (A - 1) * 6);
    let q = 0;
    for (let j = 0; j < 2 * N; j++) {
      const a = (j % N) * A;
      const b = ((j + 1) % N) * A;
      for (let i = 0; i < A - 1; i++) {
        idx[q++] = a + i; idx[q++] = a + i + 1; idx[q++] = b + i;
        idx[q++] = a + i + 1; idx[q++] = b + i + 1; idx[q++] = b + i;
      }
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);
    count = 0;
    head = 0;
    todo = 0;
  }
  alloc();

  // ---- Material --------------------------------------------------------------------------------
  const look = () => ctx.systems?.world?.terrain?.look ?? null;
  const wakeU = () => ctx.systems?.world?.terrain?.material?.uniforms?.uWakePoints ?? null;
  let material = null;
  let depth = null;
  const pl = { look: [0, 0, 0.5, 0], look2: [0, 0.5, 0, 0], noise: [0.5, 0.5], surf: [0, 0, 0, 0] };
  function makeMaterial() {
    const L = look();
    if (!L) return false;
    const m = L.createSandPropMaterial({});
    const base = m.onBeforeCompile;
    m.name = 'waker-furrow';
    m.transparent = true;
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -4;
    m.onBeforeCompile = (shader, r) => {
      base.call(m, shader, r);
      Object.assign(shader.uniforms, U);
      let vs = shader.vertexShader;
      vs = swap(vs, 'varying vec2 vSwTileUv;', `varying vec2 vSwTileUv;\n${VERT_PARS}`);
      vs = swap(vs, 'vec3 swWorld0 = ( modelMatrix * vec4( position, 1.0 ) ).xyz;', 'vec3 fwN;\nvec3 fwP = fwVertex( fwN );\nvec3 swWorld0 = fwP;');
      vs = swap(vs, 'objectNormal = vec3( normal );', 'objectNormal = fwN;');
      vs = swap(vs, 'vec4 swPp = vec4( position, 1.0 );\n\tvec3 swPn = normal;', 'vec4 swPp = vec4( fwP, 1.0 );\n\tvec3 swPn = fwN;');
      vs = swap(vs, 'transformed.y += swWake;', 'transformed = fwP;');
      vs = swap(vs, 'vSwSurf = uPropSurf;\nvSwMisc = vec4( 0.0, 0.0, uPropNoise );\nvSwLook = uPropLook;\nvSwLook2 = uPropLook2;', 'vSwSurf = vec4( 0.0, aLn.z, floor( aLn.w ) / 64.0, fract( aLn.w ) );\nvSwMisc = vec4( 0.0, 0.0, aLn.xy );\nvSwLook = aLk;\nvSwLook2 = vec4( 0.0, 0.5, 0.0, 0.0 );');
      shader.vertexShader = vs;
      let fs = shader.fragmentShader;
      fs = swap(fs, 'varying vec2 vSwTileUv;', `varying vec2 vSwTileUv;\n${FRAG_PARS}`);
      // Nothing under the hull: seen edge-on it would shine through the skin at the sand line.
      fs = swap(fs, 'vec3 swP = vSwWorld;', `float fwA = vFw.z * mix( 1.0, smoothstep( ${f1(F.CLEAR[0])}, ${f1(F.CLEAR[1])}, distance( vSwWorld.xz, uFwCaller.xy ) ), uFwCaller.z );
` + 'if ( fwA < 0.01 || vFw.w < -3.0 ) discard;\nvec3 swP = vSwWorld;\nfloat fwK = smoothstep( 0.05, 0.45, vFw.z );\nfloat fwCh;\nvec2 fwS = fwClods( swP.xz, length( dFdx( swP ) ) + length( dFdy( swP ) ), fwCh ) * fwK * ( 0.35 + 0.65 * vFw.y );');
      fs = swap(fs, '* uRippleAmount;', '* uRippleAmount * ( 1.0 - fwK );');
      fs = swap(fs, 'vec2 swSlope = swMs +', 'vec2 swSlope = swMs + fwS +');
      // Fresh sand is damp and darker on the side that faces the hull, dry and pale where it has
      // run down the outer face; hollows between the clods are darker still.
      fs = swap(fs, 'diffuseColor.rgb = swAlb;', `float fwDamp = ( 1.0 - smoothstep( 0.5, 6.0, vFw.x ) ) * smoothstep( 0.25, 0.9, vFw.y ) * clamp( uFwAmp + 0.25, 0.0, 1.0 );
swAlb *= 1.0 - 0.3 * fwDamp * fwK;
swAlb *= 1.0 + 0.22 * fwCh * fwK;
swAlb *= mix( 0.2, 1.0, smoothstep( -0.5, 1.4, vFw.w ) );
swAlb = mix( swAlb, swAlb * vec3( 1.05, 1.03, 1.0 ), smoothstep( 4.0, 9.0, vFw.x ) * fwK );
diffuseColor.rgb = swAlb;
diffuseColor.a *= fwA;`);
      shader.fragmentShader = fs;
    };
    m.customProgramCacheKey = () => `waker-furrow-8-q${m.defines.SW_Q}`;
    material = m;
    depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.name = 'waker-furrow-depth';
    depth.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, U, { uWakePoints: wakeU() });
      let vs = shader.vertexShader;
      vs = swap(vs, '#include <common>', `#include <common>\nuniform vec4 uWakePoints[16];\n${VERT_PARS}`);
      // Sunk a little: only sand standing clear of the ground casts.
      vs = swap(vs, '#include <begin_vertex>', '#include <begin_vertex>\nvec3 fwN;\ntransformed = fwVertex( fwN ) - vec3( 0.0, 0.45, 0.0 );');
      shader.vertexShader = vs;
    };
    depth.customProgramCacheKey = () => 'waker-furrow-depth-2';
    mesh.material = m;
    mesh.customDepthMaterial = depth;
    return true;
  }
  const stub = new THREE.MeshBasicMaterial({ visible: false });
  const mesh = new THREE.Mesh(geo, stub);
  mesh.name = 'waker-furrow';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  // After the Caller's prints (2) and ground shadow (3), which lie on the sand it clears round
  // him; before the Waker's far shadow (4), which falls on it.
  mesh.renderOrder = 3.5;
  mesh.visible = false;
  scene.add(mesh);
  const setShadow = () => (mesh.castShadow = preset === 'high' || preset === 'ultra');
  setShadow();
  const offQuality = ctx.events?.on?.('quality:change', () => {
    const p = presetOf(ctx.quality);
    if (p === preset) return;
    preset = p;
    alloc();
    setShadow();
  });

  // ---- Laying stations ---------------------------------------------------------------------------
  // Row by row; three clears the ranges after each upload. When many rows wait (a new strip, or
  // frames that were never drawn) the whole buffer goes up once instead.
  const touch = (k) => {
    if (!whole && at.position.updateRanges.length > 40) {
      whole = true;
      for (const n in at) at[n].clearUpdateRanges();
    }
    for (const n in at) {
      const a = at[n];
      if (!whole) a.addUpdateRange(k * A * a.itemSize, A * a.itemSize);
      a.needsUpdate = true;
    }
  };
  /** Sample the ground under station k and send the row. */
  function sampleRow(k) {
    const x0 = st.x[k];
    const z0 = st.z[k];
    const dx = st.dx[k];
    const dz = st.dz[k];
    const P = at.position.array;
    const G = at.aGrad.array;
    const S = at.aSt.array;
    const Lk = at.aLk.array;
    const Ln = at.aLn.array;
    const L = look();
    if (L?.sampleLook) L.sampleLook(x0, z0, pl);
    const o0 = k * A;
    for (let i = 0; i < A; i++) {
      const o = o0 + i;
      const x = x0 - dz * lat[i];
      const z = z0 + dx * lat[i];
      P[o * 3] = x;
      P[o * 3 + 1] = world.heightAt(x, z);
      P[o * 3 + 2] = z;
      S[o * 4] = st.D[k];
      S[o * 4 + 1] = lat[i];
      S[o * 4 + 2] = st.amp[k];
      S[o * 4 + 3] = 1;
      Lk[o * 4] = pl.look[0]; Lk[o * 4 + 1] = pl.look[1]; Lk[o * 4 + 2] = pl.look[2]; Lk[o * 4 + 3] = pl.look[3];
      Ln[o * 4] = pl.noise[0]; Ln[o * 4 + 1] = pl.noise[1]; Ln[o * 4 + 2] = pl.surf[1];
      // Red and dark share one float (whole part / 64, fraction).
      Ln[o * 4 + 3] = Math.round(clamp01(pl.surf[2]) * 64) + Math.min(0.995, clamp01(pl.surf[3]));
    }
    // Ground slope: across from this row, along from the row before it.
    const kp = (k - 1 + N) % N;
    const joined = Math.abs(st.D[k] - st.D[kp] - F.STEP) < 0.6 * F.STEP && !st.todo[kp];
    const len = Math.hypot(x0 - st.x[kp], z0 - st.z[kp]) || F.STEP;
    for (let i = 0; i < A; i++) {
      const o = o0 + i;
      const a = Math.max(0, i - 1);
      const b = Math.min(A - 1, i + 1);
      const gr = (P[(o0 + b) * 3 + 1] - P[(o0 + a) * 3 + 1]) / (lat[b] - lat[a]);
      const gf = joined ? (P[o * 3 + 1] - P[(kp * A + i) * 3 + 1]) / len : 0;
      G[o * 2] = -dz * gr + dx * gf;
      G[o * 2 + 1] = dx * gr + dz * gf;
    }
    touch(k);
  }
  function lay(x, z, dx, dz, D, amp, now) {
    const k = head;
    head = (head + 1) % N;
    if (count < N) count++;
    else if (st.todo[k]) todo--;
    st.x[k] = x;
    st.z[k] = z;
    st.dx[k] = dx;
    st.dz[k] = dz;
    st.D[k] = D;
    st.amp[k] = amp;
    st.todo[k] = now ? 0 : 1;
    if (now) sampleRow(k);
    else {
      // Placed but not drawn until its ground heights are in.
      const S = at.aSt.array;
      const P = at.position.array;
      for (let i = 0; i < A; i++) {
        const o = k * A + i;
        P[o * 3] = x - dz * lat[i];
        P[o * 3 + 1] = -500;
        P[o * 3 + 2] = z + dx * lat[i];
        S[o * 4] = D;
        S[o * 4 + 3] = 0;
      }
      touch(k);
      todo++;
    }
    const first = (head - count + N) % N;
    geo.setDrawRange(first * (A - 1) * 6, Math.max(0, count - 1) * (A - 1) * 6);
  }
  function clear() {
    count = 0;
    head = 0;
    todo = 0;
    geo.setDrawRange(0, 0);
  }

  let gone = 0;
  let amp = 0;
  let vSm = WORM.V_CRUISE;
  let shown = true;
  let live = false;
  /** Nearest station to (x, z) and its signed offset along the path. */
  const near = { k: -1, d2: 0, along: 0 };
  function nearest(x, z) {
    near.k = -1;
    near.d2 = Infinity;
    for (let j = 0; j < count; j++) {
      const k = (head - 1 - j + N) % N;
      const ex = x - st.x[k];
      const ez = z - st.z[k];
      const d2 = ex * ex + ez * ez;
      if (d2 < near.d2) {
        near.d2 = d2;
        near.k = k;
        near.along = ex * st.dx[k] + ez * st.dz[k];
      } else if (d2 > near.d2 + 2500 && j > 40) break;
    }
    return near;
  }

  const api = {
    mesh,
    uniforms: U,
    get count() {
      return count;
    },
    get across() {
      return A;
    },
    get attributes() {
      return at;
    },
    /** Height of the bank on the hull right now, metres (the hide's damp line follows it). */
    get bank() {
      return live ? (F.BANK[0] + F.BANK[1] * amp) * 0.9 : 0;
    },
    /** Furrow strength now (furrowAmp, smoothed). */
    get amp() {
      return amp;
    },
    /**
     * @param {number} dt
     * @param {{spine: Float32Array, speed: number, emergence: number}|null} src null while away
     */
    update(dt, src) {
      // Until the terrain's sand material exists the strip is laid but not shown.
      if (!material && makeMaterial()) clear();
      // Also while the Waker is away: his track is still there to walk on.
      const pl0 = ctx.state?.player;
      const foot = ctx.state?.mode === 'riding' ? 0 : 1;
      if (pl0?.position) U.uFwCaller.value.set(pl0.position.x, pl0.position.z, foot);
      if (!src || !src.spine) {
        live = false;
        amp += (0 - amp) * (1 - Math.exp(-dt / 1.5));
        gone += dt;
        U.uFwGone.value = gone;
        U.uFwAmp.value = amp;
        if (gone > F.GONE_T && count) clear();
        // Whatever is left lies behind the tail now.
        mesh.visible = shown && count > 1 && !!material;
        return;
      }
      const S = src.spine;
      live = true;
      gone = 0;
      U.uFwGone.value = 0;
      const v = src.speed || 0;
      amp += (furrowAmp(v) - amp) * (1 - Math.exp(-dt / 0.7));
      vSm += (Math.max(v, 6) - vSm) * (1 - Math.exp(-dt / 4));
      U.uFwAmp.value = amp;
      U.uFwV.value = vSm;
      U.uFwHead.value.set(S[0], S[1], S[2]);

      // Lead: the first node whose belly is in the sand. While the head is reared up the furrow
      // goes on from where the body leaves the ground.
      let iL = 0;
      while (iL < SPINE_NODES - 1 && S[iL * 4 + 1] - 0.94 * S[iL * 4 + 3] > S[ROW + iL * 4 + 3] + 0.5) iL++;
      const sL = iL * SPINE_DS;
      const lx = S[iL * 4];
      const lz = S[iL * 4 + 2];
      let fx = S[ROW + iL * 4];
      let fz = S[ROW + iL * 4 + 2];
      const fl = Math.hypot(fx, fz) || 1;
      fx /= fl;
      fz /= fl;
      if (count > 0) nearest(lx, lz);
      if (count === 0 || near.d2 > 20 * 20) {
        // A new strip: along the body from the tail, then on to the front, sampled over the
        // next frames from the newest row back.
        clear();
        // Already running on the surface (a loaded game, a jump cut): the track it came by, too.
        const nT = SPINE_NODES - 1;
        const back = v > 4 && S[nT * 4 + 1] + 0.94 * S[nT * 4 + 3] > S[ROW + nT * 4 + 3] ? F.PREFILL : 0;
        for (let s = WORM.LENGTH + back; s > sL; s -= F.STEP) {
          const i = Math.min(SPINE_NODES - 1, Math.round(s / SPINE_DS));
          const over = Math.max(0, s - WORM.LENGTH);
          let dx = S[ROW + i * 4];
          let dz = S[ROW + i * 4 + 2];
          const l = Math.hypot(dx, dz) || 1;
          dx /= l;
          dz /= l;
          lay(S[i * 4] - dx * over, S[i * 4 + 2] - dz * over, dx, dz, -s, furrowAmp(v), false);
        }
        lay(lx, lz, fx, fz, -sL, amp, false);
        nearest(lx, lz);
      }
      const D = near.k >= 0 ? st.D[near.k] + near.along : -sL;
      U.uFwD.value = D + sL;
      // Lay ahead of the front.
      let last = (head - 1 + N) % N;
      let guard = 0;
      while (st.D[last] < D + F.AHEAD - F.STEP * 0.001 && guard++ < 12) {
        const a = st.D[last] + F.STEP - D;
        if (a < -0.5 * F.STEP) break;
        lay(lx + fx * a, lz + fz * a, fx, fz, st.D[last] + F.STEP, furrowAmp(v), todo === 0);
        last = (head - 1 + N) % N;
      }
      // Rows still waiting for their ground heights, newest first.
      let fill = F.FILL;
      for (let j = 0; todo > 0 && fill > 0 && j < count; j++) {
        const k = (head - 1 - j + N) % N;
        if (!st.todo[k]) continue;
        st.todo[k] = 0;
        todo--;
        fill--;
        sampleRow(k);
      }
      mesh.visible = shown && count > 1 && !!material;
    },
    reset() {
      clear();
      amp = 0;
      gone = 0;
      live = false;
      mesh.visible = false;
    },
    setVisible(v) {
      shown = v;
      if (!v) mesh.visible = false;
    },
    dispose() {
      offQuality?.();
      scene.remove(mesh);
      geo.dispose();
      material?.dispose();
      depth?.dispose();
      stub.dispose();
    },
  };
  return api;
}
