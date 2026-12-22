/**
 * Rock material for every rock mesh in the world: formations, boulders, slabs, scree, the
 * cracked rock pavement and (through `mode`) bone, ruin and salt props.
 *
 * Three scales, always (realism bible 4):
 *  - macro: silhouette and ledges are geometry (scatter.js), aligned with the colour bands
 *    because both read the same world-space strata section (`strataY` / `rkStrataY`).
 *  - meso: a vertex-shader ledge offset on small rocks (hard beds stand proud), baked
 *    per-vertex occlusion and curvature (`aRockAO`).
 *  - micro: a GPU-baked, tileable sandstone detail map (lumps, spalled plates, crack
 *    network, pits) sampled triplanar at two scales, plus lamination grooves; every layer
 *    fades by pixel footprint.
 *
 * Shading on top of MeshStandardMaterial (so fog, shadows and tone mapping are the shared
 * ones): crisp horizontal strata from a per-palette LUT (mirrored 128 m section), desert
 * varnish streaks under hard beds, sand on up-facing surfaces in the terrain's own sand
 * colour (a baked region sand map), base and crevice occlusion, edge wear on convex edges.
 *
 * Geometry attributes read by the shader (all optional; WebGL defaults keep it neutral):
 *  - `aRock`   vec4 (per instance or per vertex): palette index, base Y (ground under the
 *              rock), rock height (m), ledge size (m, 0 = no vertex ledges).
 *  - `aRockAO` vec4 (per vertex): occlusion 0..1, curvature -1..1 (convex > 0),
 *              height above local ground + 1 (0 = unknown), sandiness (default 1).
 * @module world/rockMaterial
 */
import * as THREE from 'three';
import { mulberry32 } from '../core/rng.js';
import { regionWeights, REGION_COUNT } from './regions.js';
import { bakeMicroDetail, MICRO_SLOPE } from './rockLook/microBake.js';
import { paveJointFn, PAVE_JOINT, PAVE_POST, PAVE_NORMAL, PAVE_SINK, PAVE_FAR } from './rockLook/pavementLook.js';

// ---------------------------------------------------------------------------------------
// Conventions

/** World height of one strata section, metres (the LUT repeats mirrored). */
export const STRATA_PERIOD = 128;
/** LUT texels per section (0.25 m per texel). */
export const STRATA_SIZE = 512;
/** Rows per palette block in the LUT texture (keeps mip levels 0..4 inside a block). */
const ROWS_PER_PALETTE = 16;
const PALETTE_SLOTS = 8;

/** Palette indices (`aRock.x`). */
export const PALETTE = Object.freeze({
  kessamir: 0,
  narrows: 1,
  ashen: 2,
  emberfall: 3,
  camp: 4,
  salt: 5,
  bone: 6,
  ruin: 7,
});

/** Palette colours (sRGB hex) per palette index, deep reds and ochres. */
const PALETTE_COLORS = [
  ['#8C3B24', '#A9552F', '#C4733B', '#D49A5A', '#B8683A', '#7A2E1E', '#E0B27A', '#5E2A1E'],
  ['#B5613A', '#C98A55', '#9A4A2C', '#D8A26C', '#A85A34', '#7E3A22'],
  ['#6B625A', '#8A7F73', '#5A524C', '#7A6A5C', '#8E6E58', '#4A4541'],
  ['#9E3A22', '#C0562E', '#7C2A1A', '#B4643A', '#A84A2A', '#D08452'],
  ['#9A4A2C', '#B8683A', '#CF8E55', '#DDB07A', '#8C3B24', '#A9552F', '#6E3220'],
  ['#EDE8DC', '#E2DACB', '#D8CFBF', '#EFEBE2'],
  ['#D8CCB0', '#CFC2A4', '#E2D8C0'],
  ['#CDBB98', '#C4B08C', '#D6C6A6'],
];

/** Cap rock colour per palette (Ashen Stair basalt caps), sRGB hex or null. */
const PALETTE_CAPS = [null, null, '#4A4541', null, null, null, null, null];

/** Rock modes for `createRockMaterial`. */
const MODES = { strata: 0, basalt: 1, bone: 2, ruin: 3, salt: 4, crystal: 5 };

/** Region index (regions.js) to strata palette. */
const REGION_PALETTE = [PALETTE.camp, PALETTE.kessamir, PALETTE.salt, PALETTE.narrows, PALETTE.ashen, PALETTE.narrows, PALETTE.kessamir, PALETTE.emberfall];

/**
 * Linear sand albedo per region, matched to the terrain shader's sand (so sand on rock
 * ledges and drifts at rock bases meets the dunes without a seam).
 */
// The terrain's own sand (sandMaterial.js, bible 2.6): tone B to A at 0.55, #B08456 .. #C2A075
// (the same family as SAND_ALBEDO in lightTable.js); Ashen Stair #8C7460 .. #B79A78; Emberfall
// #9A5536 .. #B8734A. The older, brighter values made aprons and sand caps stand out.
const REGION_SAND = [
  [0.492, 0.297, 0.14],
  [0.492, 0.297, 0.14],
  [0.8, 0.78, 0.73],
  [0.492, 0.297, 0.14],
  [0.378, 0.256, 0.156],
  [0.492, 0.297, 0.14],
  [0.492, 0.297, 0.14],
  [0.409, 0.135, 0.054],
];

/**
 * Strata palette for a region.
 * @param {number} regionIndex dominant region index (regions.js)
 * @returns {number} palette index
 */
export function paletteForRegion(regionIndex) {
  return REGION_PALETTE[regionIndex] ?? PALETTE.kessamir;
}

// ---------------------------------------------------------------------------------------
// Strata section (pure, shared by the GPU LUT and the geometry builders)

/**
 * Strata section coordinate (metres) of a world point: beds are horizontal on every face,
 * undulate gently and dip about half a degree. Identical to `rkStrataY` in GLSL.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {number}
 */
export function strataY(x, y, z) {
  return (
    y + 1.6 * Math.sin(x * 0.0023 + 1.3) * Math.sin(z * 0.0019 - 0.7) + 0.7 * Math.sin(x * 0.011 + z * 0.007) + 0.009 * x + 0.005 * z +
    // look-props P1c: band edges not ruled (depends on x, z only; mirrored in rkStrataY).
    0.55 * Math.sin(x * 0.017 + 0.6) * Math.sin(z * 0.013 - 1.1) + 0.45 * Math.sin(x * 0.011 - z * 0.014 + 2.3) + 0.2 * Math.sin(x * 0.11 + z * 0.07) * Math.sin(z * 0.09 - x * 0.13)
  );
}

/**
 * LUT texel index of a strata coordinate (mirrored repeat, like the GPU sampler).
 * @param {number} sy strata coordinate from `strataY`
 * @returns {number} integer in [0, STRATA_SIZE)
 */
export function strataIndex(sy) {
  let t = sy / STRATA_PERIOD;
  t -= 2 * Math.floor(t / 2);
  if (t > 1) t = 2 - t;
  return Math.min(STRATA_SIZE - 1, Math.max(0, Math.floor(t * STRATA_SIZE)));
}

function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/**
 * @typedef {Object} StrataLUT
 * @property {Uint8Array} color   STRATA_SIZE * 4: sRGB rgb colour, a = fine hardness * 255
 * @property {Float32Array} macro STRATA_SIZE: cliff-former (1) vs slope-former (0) units
 * @property {Float32Array} fine  STRATA_SIZE: bed hardness 0..1
 * @property {Float32Array} ledge STRATA_SIZE: smoothed combined hardness for ledges
 * @property {Float32Array} varnish STRATA_SIZE: varnish propensity (hard bed just above)
 * @property {Uint16Array} bed   STRATA_SIZE: bed index (consecutive texels of one bed share it)
 */

/**
 * Build a strata section: macro units 4..22 m thick (cliff-formers hard, slope-formers
 * soft), each made of beds 0.3..4 m thick (log-distributed, thin beds hard).
 * Pure and deterministic.
 * @param {number} seed
 * @param {string[]} palette sRGB hex colours
 * @returns {StrataLUT}
 */
export function createStrataLUT(seed, palette) {
  const rand = mulberry32(seed);
  const n = STRATA_SIZE;
  const color = new Uint8Array(n * 4);
  const macro = new Float32Array(n);
  const fine = new Float32Array(n);
  const ledge = new Float32Array(n);
  const varnish = new Float32Array(n);
  const bed = new Uint16Array(n);
  let bedId = 0;
  // Cliff-forming units take the paler half of the palette, slope-formers the deeper reds.
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const cols = palette.map(hexToRgb).sort((a, b) => lum(a) - lum(b));
  const half = Math.max(1, Math.floor(cols.length / 2));
  const texPerM = n / STRATA_PERIOD;
  let i = 0;
  let unitCliff = rand() < 0.5;
  while (i < n) {
    unitCliff = rand() < (unitCliff ? 0.35 : 0.7);
    const unitLen = Math.max(8, Math.round((5 + 20 * rand()) * texPerM));
    const mH = unitCliff ? 0.72 + 0.28 * rand() : 0.08 + 0.25 * rand();
    const pool = unitCliff ? cols.slice(cols.length - half - 1) : cols.slice(0, half + 1);
    const unitCol = pool[Math.floor(rand() * pool.length)];
    const unitTint = 0.86 + 0.28 * rand();
    const unitEnd = Math.min(n, i + unitLen);
    while (i < unitEnd) {
      const r = rand();
      const thickM = Math.exp(Math.log(0.3) + (Math.log(4) - Math.log(0.3)) * Math.pow(r, 1.4));
      const len = Math.max(1, Math.round(thickM * texPerM));
      const bedCol = cols[Math.floor(rand() * cols.length)];
      const mixK = 0.08 + 0.22 * rand();
      const thin = thickM < 0.9;
      const fH = Math.min(1, Math.max(0, mH + (thin ? 0.18 : -0.12) + (rand() - 0.5) * 0.3));
      const tint = unitTint * (0.95 + 0.1 * rand());
      bedId++;
      for (let k = 0; k < len && i < n; k++, i++) {
        const grain = 0.97 + 0.06 * rand();
        for (let c = 0; c < 3; c++) {
          const v = (unitCol[c] * (1 - mixK) + bedCol[c] * mixK) * tint * grain;
          color[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
        }
        color[i * 4 + 3] = Math.round(fH * 255);
        macro[i] = mH;
        fine[i] = fH;
        bed[i] = bedId;
      }
    }
  }
  // Ledge hardness: macro and bed hardness, lightly smoothed (vertex-rate sampling).
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let k = -2; k <= 2; k++) {
      const q = Math.min(n - 1, Math.max(0, j + k));
      s += 0.55 * macro[q] + 0.45 * fine[q];
    }
    ledge[j] = s / 5;
  }
  // Varnish runs down from the lip of a harder bed a little higher up the section.
  for (let j = 0; j < n; j++) {
    let best = 0;
    for (let k = 1; k <= 16; k++) {
      const q = Math.min(n - 1, j + k);
      best = Math.max(best, ledge[q] - ledge[j]);
    }
    varnish[j] = Math.min(1, best * 2.5);
  }
  return { color, macro, fine, ledge, varnish, bed };
}

// ---------------------------------------------------------------------------------------
// Joint network of rock pavement (pure, mirrored by `rkJoint` in GLSL)

/** Main joint set spacing, metres. */
export const JOINT_A = 4.6;
/** Cross joint spacing, metres. */
export const JOINT_B = 3.3;

function fract(v) {
  return v - Math.floor(v);
}

/**
 * Joint network of sandstone pavement at (x, z): a dominant, gently curving main set and
 * a cross set offset per strip, so cross joints end against the main joints (T-junctions)
 * like real jointed slickrock; a fifth of the cross joints are missing (long plates) and a
 * few main joints are master joints (wider and deeper). Identical to `rkJoint` in GLSL.
 * @param {number} x
 * @param {number} z
 * @param {{d: number, master: number, plate: number, open: number}} out d = distance to the nearest
 *   joint (metres), master = 1 on a master joint, plate = plate id (for per-plate variation),
 *   open = how open that joint is (0 hairline .. 1)
 * @returns {{d: number, master: number, plate: number, open: number}}
 */
export function jointAt(x, z, out) {
  const ang = 0.62 + 0.35 * Math.sin(x * 0.0011 + 0.4) * Math.sin(z * 0.0013 - 1.1);
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const wx = x + 2.2 * Math.sin(z * 0.041 + 1.7) + 0.8 * Math.sin(z * 0.19 + x * 0.07) + 0.3 * Math.sin(z * 0.61 - x * 0.23);
  const wz = z + 2.2 * Math.sin(x * 0.037 - 0.6) + 0.8 * Math.sin(x * 0.17 - z * 0.09) + 0.3 * Math.sin(x * 0.67 + z * 0.29);
  // Main set: spacing varies (monotone warp of the joint coordinate).
  const u0 = (wx * ca + wz * sa) / JOINT_A;
  const ua = u0 + 0.2 * Math.sin(u0 * 1.9 + 0.7) + 0.08 * Math.sin(u0 * 4.3 + 2.9);
  const dd = 1 + 0.38 * Math.cos(u0 * 1.9 + 0.7) + 0.344 * Math.cos(u0 * 4.3 + 2.9);
  const ka = Math.floor(ua);
  const fa = ua - ka;
  // Cross set: own spacing and a slightly different strike in every strip.
  const sb = JOINT_B * (0.6 + 1.2 * fract(ka * 0.7548));
  const ab = ang + (fract(ka * 0.3819) - 0.5) * 0.6;
  const ub = (wz * Math.cos(ab) - wx * Math.sin(ab)) / sb + fract(ka * 0.618034);
  const kb = Math.floor(ub);
  const fb = ub - kb;
  const na = fa < 0.5 ? ka : ka + 1;
  const da = (Math.min(fa, 1 - fa) * JOINT_A) / dd;
  const nb = fb < 0.5 ? kb : kb + 1;
  const onB = fract(nb * 0.4142 + ka * 0.732) < 0.62;
  const db = onB ? Math.min(fb, 1 - fb) * sb : sb;
  out.d = Math.min(da, db);
  out.master = da < db && fract(na * 0.1373) < 0.3 ? 1 : 0;
  const op = da < db ? fract(na * 0.531) : fract(nb * 0.29 + ka * 0.11);
  out.open = out.master ? 1 : op * op;
  out.plate = ka * 7.31 + (fract(kb * 0.4142 + ka * 0.732) < 0.62 ? kb : kb - 1) * 3.17;
  return out;
}

/** Per-palette LUTs (pure data, shared by geometry builders and the GPU textures). */
let lutCache = null;

/**
 * Strata LUTs for every palette (built once).
 * @returns {StrataLUT[]}
 */
export function getStrataLUTs() {
  if (!lutCache) lutCache = PALETTE_COLORS.map((p, k) => createStrataLUT(0x5d7a + k * 7919, p));
  return lutCache;
}

/**
 * Ledge hardness at a world point for a palette (what the geometry builders use so that
 * baked ledges line up with the colour bands).
 * @param {number} palette
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {{macro: number, fine: number}} shared scratch object
 */
export function hardnessAt(palette, x, y, z) {
  const lut = getStrataLUTs()[palette] ?? getStrataLUTs()[0];
  const i = strataIndex(strataY(x, y, z));
  HARD_OUT.macro = lut.macro[i];
  HARD_OUT.fine = lut.fine[i];
  return HARD_OUT;
}
const HARD_OUT = { macro: 0.5, fine: 0.5 };

/**
 * Linear sand colour at a world point, blended by region weights. Writes into `out`.
 * @param {number} x
 * @param {number} z
 * @param {number[]|Float32Array} out length >= 3
 * @param {Float64Array} [w] scratch weights (length REGION_COUNT)
 */
export function sandColorAt(x, z, out, w = SAND_W) {
  regionWeights(x, z, w);
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  for (let r = 0; r < REGION_COUNT; r++) {
    out[0] += w[r] * REGION_SAND[r][0];
    out[1] += w[r] * REGION_SAND[r][1];
    out[2] += w[r] * REGION_SAND[r][2];
  }
  return out;
}
const SAND_W = new Float64Array(REGION_COUNT);

// ---------------------------------------------------------------------------------------
// Shared GPU resources (built once per renderer)

const SAND_MAP_SIZE = 64;
const SAND_MAP_HALF = 7000;
const DETAIL_SIZE = 1024;
const NOISE_SIZE = 256;

const BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

// Tileable procedural sandstone: mode 0 = detail (RG slope/8 + 0.5, B height, A cavity),
// mode 1 = noise (four periodic fbm / cellular channels).
const BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform float uMode;
uniform float uRes;
uniform float uTile;

float h21( vec2 q ) { return fract( sin( dot( q, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float vnoise( vec2 p, float per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = h21( mod( i, per ) );
	float b = h21( mod( i + vec2( 1.0, 0.0 ), per ) );
	float c = h21( mod( i + vec2( 0.0, 1.0 ), per ) );
	float d = h21( mod( i + vec2( 1.0, 1.0 ), per ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
float fbm( vec2 p, float per, int oct ) {
	float s = 0.0, a = 0.5, n = 0.0;
	for ( int i = 0; i < 7; i++ ) {
		if ( i >= oct ) break;
		s += a * vnoise( p, per );
		n += a;
		p *= 2.0; per *= 2.0; a *= 0.5;
	}
	return s / n;
}
vec3 voro( vec2 p, float per ) {
	vec2 i = floor( p ), f = fract( p );
	float f1 = 8.0, f2 = 8.0, id = 0.0;
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			vec2 g = vec2( float( x ), float( y ) );
			vec2 c = mod( i + g, per );
			vec2 o = vec2( h21( c ), h21( c + 19.19 ) );
			vec2 r = g + o - f;
			float d = dot( r, r );
			if ( d < f1 ) { f2 = f1; f1 = d; id = h21( c + 7.7 ); }
			else if ( d < f2 ) { f2 = d; }
		}
	}
	return vec3( sqrt( f1 ), sqrt( f2 ), id );
}
// Height in metres over one tile; also returns the cavity amount. Mode 0: grain, lumps,
// a sparse broken crack set and a few solution pits. Mode 2: broad lumps only.
float rockH( vec2 uv, out float cav ) {
	// One return at the end, every path assigns h and cav (an early return made the HLSL
	// translator warn about an uninitialized f_rockH).
	float h = 0.0;
	cav = 0.0;
	float lumps = fbm( uv * 4.0, 4.0, 5 );
	if ( uMode > 1.5 ) {
		cav = clamp( ( 0.45 - lumps ) * 2.0, 0.0, 1.0 );
		h = 0.06 * lumps + 0.015 * fbm( uv * 16.0 + 4.1, 16.0, 3 );
	} else {
		vec2 w = vec2( fbm( uv * 6.0, 6.0, 3 ), fbm( uv * 6.0 + vec2( 5.2, 1.3 ), 6.0, 3 ) ) - 0.5;
		float grain = fbm( uv * 48.0, 48.0, 3 );
		vec3 v1 = voro( uv * 4.0 + w * 0.15, 4.0 );
		float m1 = smoothstep( 0.6, 0.7, fbm( uv * 3.0 + 9.1, 3.0, 2 ) ) * smoothstep( 0.35, 0.6, fbm( uv * 13.0 + 1.9, 13.0, 2 ) );
		float c1 = ( 1.0 - smoothstep( 0.0, 0.025, v1.y - v1.x ) ) * m1;
		vec3 v2 = voro( uv * 11.0 + w * 0.3, 11.0 );
		float m2 = smoothstep( 0.62, 0.72, fbm( uv * 5.0 + 2.3, 5.0, 2 ) ) * smoothstep( 0.35, 0.6, fbm( uv * 17.0 + 4.4, 17.0, 2 ) );
		float c2 = ( 1.0 - smoothstep( 0.0, 0.03, v2.y - v2.x ) ) * m2;
		vec3 vp = voro( uv * 20.0, 20.0 );
		float pit = ( 1.0 - smoothstep( 0.04, 0.2, vp.x ) ) * step( 0.93, vp.z );
		cav = clamp( c1 * 0.4 + c2 * 0.3 + pit * 0.6 + ( 0.4 - lumps ) * 0.15, 0.0, 1.0 );
		h = 0.012 * lumps + 0.0025 * grain - 0.0035 * c1 - 0.0012 * c2 - 0.004 * pit;
	}
	return h;
}
void main() {
	vec2 uv = vUv;
	if ( uMode > 0.5 && uMode < 1.5 ) {
		gl_FragColor = vec4( fbm( uv * 4.0, 4.0, 5 ), fbm( uv * 8.0 + 3.3, 8.0, 4 ), fbm( uv * 16.0 + 1.7, 16.0, 3 ), voro( uv * 8.0, 8.0 ).x );
		return;
	}
	float e = 1.0 / uRes;
	float cav = 0.0;
	float dummy = 0.0;
	float h = rockH( uv, cav );
	float hx = rockH( uv + vec2( e, 0.0 ), dummy ) - rockH( uv - vec2( e, 0.0 ), dummy );
	float hy = rockH( uv + vec2( 0.0, e ), dummy ) - rockH( uv - vec2( 0.0, e ), dummy );
	vec2 slope = vec2( hx, hy ) / ( 2.0 * e * uTile );
	gl_FragColor = vec4( clamp( slope / 8.0 + 0.5, 0.0, 1.0 ), clamp( ( h + 0.022 ) / 0.04, 0.0, 1.0 ), cav );
}
`;

/** World size of one detail tile, metres (0.25 cm per texel at 1024). */
const DETAIL_TILE_M = 2.6;

function bakeTarget(renderer, size, mode) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
  });
  rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const mat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: BAKE_FRAG,
    uniforms: { uMode: { value: mode }, uRes: { value: size }, uTile: { value: DETAIL_TILE_M } },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  renderer.autoClear = true;
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAuto;
  quad.geometry.dispose();
  mat.dispose();
  return rt;
}

/**
 * @typedef {Object} RockResources
 * @property {THREE.DataTexture} strata  palette LUT (sRGB rgb colour, a fine hardness)
 * @property {THREE.DataTexture} hard    r macro, g ledge, b varnish, a fine hardness
 * @property {THREE.Texture} detail      baked sandstone detail
 * @property {THREE.Texture} macro       baked broad lumps (second detail scale)
 * @property {THREE.Texture} noise       baked tileable noise
 * @property {THREE.DataTexture} sand    region sand colour over the world
 * @property {Record<string, {value: any}>} uniforms shared by every rock material
 * @property {THREE.MeshDepthMaterial} depth shadow depth material with the same ledges
 */

/** @type {WeakMap<THREE.WebGLRenderer, RockResources>} */
const resources = new WeakMap();

function buildLUTTextures() {
  const luts = getStrataLUTs();
  const H = PALETTE_SLOTS * ROWS_PER_PALETTE;
  const col = new Uint8Array(STRATA_SIZE * H * 4);
  const hard = new Uint8Array(STRATA_SIZE * H * 4);
  for (let p = 0; p < PALETTE_SLOTS; p++) {
    const lut = luts[p];
    for (let r = 0; r < ROWS_PER_PALETTE; r++) {
      const row = p * ROWS_PER_PALETTE + r;
      col.set(lut.color, row * STRATA_SIZE * 4);
      for (let i = 0; i < STRATA_SIZE; i++) {
        const o = (row * STRATA_SIZE + i) * 4;
        hard[o] = Math.round(lut.macro[i] * 255);
        hard[o + 1] = Math.round(lut.ledge[i] * 255);
        hard[o + 2] = Math.round(lut.varnish[i] * 255);
        hard[o + 3] = Math.round(lut.fine[i] * 255);
      }
    }
  }
  const mk = (data, cs) => {
    const t = new THREE.DataTexture(data, STRATA_SIZE, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = cs;
    t.wrapS = THREE.MirroredRepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  };
  return { strata: mk(col, THREE.SRGBColorSpace), hard: mk(hard, THREE.NoColorSpace) };
}

function buildSandMap() {
  const n = SAND_MAP_SIZE;
  const data = new Uint8Array(n * n * 4);
  const c = [0, 0, 0];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = -SAND_MAP_HALF + ((i + 0.5) / n) * 2 * SAND_MAP_HALF;
      const z = -SAND_MAP_HALF + ((j + 0.5) / n) * 2 * SAND_MAP_HALF;
      sandColorAt(x, z, c);
      const o = (j * n + i) * 4;
      data[o] = Math.round(c[0] * 255);
      data[o + 1] = Math.round(c[1] * 255);
      data[o + 2] = Math.round(c[2] * 255);
      data[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function capUniform() {
  return PALETTE_CAPS.map((hex) => {
    if (!hex) return new THREE.Vector4(0, 0, 0, 0);
    const c = new THREE.Color(hex);
    return new THREE.Vector4(c.r, c.g, c.b, 1);
  });
}

/**
 * Shared textures, uniforms and the shadow depth material (built on first use).
 * @param {THREE.WebGLRenderer} renderer
 * @returns {RockResources}
 */
export function getRockResources(renderer) {
  let r = resources.get(renderer);
  if (r) return r;
  const { strata, hard } = buildLUTTextures();
  const detail = bakeTarget(renderer, DETAIL_SIZE, 0).texture;
  const macro = bakeTarget(renderer, 512, 2).texture;
  const noise = bakeTarget(renderer, NOISE_SIZE, 1).texture;
  // Rock ground micro detail (look-props P2).
  const micro = bakeMicroDetail(renderer).texture;
  const sand = buildSandMap();
  const uniforms = {
    tRkStrata: { value: strata },
    tRkHard: { value: hard },
    tRkDetail: { value: detail },
    tRkMacro: { value: macro },
    tRkNoise: { value: noise },
    tRkSand: { value: sand },
    tRkMicro: { value: micro },
    uRkLedge: { value: 0.07 },
    uRkCap: { value: capUniform() },
    uRkFacet: { value: 0.0 },
  };
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { tRkHard: uniforms.tRkHard, uRkLedge: uniforms.uRkLedge });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', DEPTH_PROJECT);
  };
  depth.customProgramCacheKey = () => 'sandwake-rock-depth-1';
  r = { strata, hard, detail, macro, noise, sand, uniforms, depth };
  resources.set(renderer, r);
  return r;
}

// ---------------------------------------------------------------------------------------
// GLSL

/** Reusable GLSL: strata coordinate and LUT row helpers (also usable by the terrain). */
export const ROCK_GLSL = /* glsl */ `
#define RK_PERIOD ${STRATA_PERIOD.toFixed(1)}
#define RK_ROWS ${(PALETTE_SLOTS * ROWS_PER_PALETTE).toFixed(1)}
float rkStrataY( vec3 p ) {
	return p.y + 1.6 * sin( p.x * 0.0023 + 1.3 ) * sin( p.z * 0.0019 - 0.7 ) + 0.7 * sin( p.x * 0.011 + p.z * 0.007 ) + 0.009 * p.x + 0.005 * p.z
		+ 0.55 * sin( p.x * 0.017 + 0.6 ) * sin( p.z * 0.013 - 1.1 ) + 0.45 * sin( p.x * 0.011 - p.z * 0.014 + 2.3 ) + 0.2 * sin( p.x * 0.11 + p.z * 0.07 ) * sin( p.z * 0.09 - p.x * 0.13 );
}
float rkRow( float palette ) {
	return ( floor( palette + 0.5 ) * ${ROWS_PER_PALETTE.toFixed(1)} + ${(ROWS_PER_PALETTE / 2).toFixed(1)} ) / RK_ROWS;
}
// Pavement joint network (mirrors jointAt in rockMaterial.js): x = distance to the nearest
// joint (m), y = 1 on a master joint, z = per-plate hash 0..1, w = openness 0..1.
vec4 rkJoint( vec2 p ) {
	float ang = 0.62 + 0.35 * sin( p.x * 0.0011 + 0.4 ) * sin( p.y * 0.0013 - 1.1 );
	float ca = cos( ang );
	float sa = sin( ang );
	vec2 w = p + vec2(
		2.2 * sin( p.y * 0.041 + 1.7 ) + 0.8 * sin( p.y * 0.19 + p.x * 0.07 ) + 0.3 * sin( p.y * 0.61 - p.x * 0.23 ),
		2.2 * sin( p.x * 0.037 - 0.6 ) + 0.8 * sin( p.x * 0.17 - p.y * 0.09 ) + 0.3 * sin( p.x * 0.67 + p.y * 0.29 ) );
	float u0 = ( w.x * ca + w.y * sa ) / ${JOINT_A.toFixed(3)};
	float ua = u0 + 0.2 * sin( u0 * 1.9 + 0.7 ) + 0.08 * sin( u0 * 4.3 + 2.9 );
	float dd = 1.0 + 0.38 * cos( u0 * 1.9 + 0.7 ) + 0.344 * cos( u0 * 4.3 + 2.9 );
	float ka = floor( ua );
	float fa = ua - ka;
	float sb = ${JOINT_B.toFixed(3)} * ( 0.6 + 1.2 * fract( ka * 0.7548 ) );
	float ab = ang + ( fract( ka * 0.3819 ) - 0.5 ) * 0.6;
	float ub = ( w.y * cos( ab ) - w.x * sin( ab ) ) / sb + fract( ka * 0.618034 );
	float kb = floor( ub );
	float fb = ub - kb;
	float na = fa < 0.5 ? ka : ka + 1.0;
	float da = min( fa, 1.0 - fa ) * ${JOINT_A.toFixed(3)} / dd;
	float nb = fb < 0.5 ? kb : kb + 1.0;
	float onB = fract( nb * 0.4142 + ka * 0.732 ) < 0.62 ? 1.0 : 0.0;
	float db = mix( sb, min( fb, 1.0 - fb ) * sb, onB );
	float kbe = fract( kb * 0.4142 + ka * 0.732 ) < 0.62 ? kb : kb - 1.0;
	float master = ( da < db && fract( na * 0.1373 ) < 0.3 ) ? 1.0 : 0.0;
	float id = fract( sin( mod( ka * 7.31 + kbe * 3.17, 1000.0 ) * 12.9898 ) * 43758.5453 );
	float op = da < db ? fract( na * 0.531 ) : fract( nb * 0.29 + ka * 0.11 );
	return vec4( min( da, db ), master, id, master > 0.5 ? 1.0 : op * op );
}
`;

const VERT_PARS = /* glsl */ `
attribute vec4 aRock;
uniform sampler2D tRkHard;
uniform float uRkLedge;
${ROCK_GLSL}
// World position of a vertex with the strata ledge offset: hard beds stand proud on
// side faces. Instancing supports non-uniform scale (inverse-transpose normal).
vec4 rkWorld( vec3 lp, vec3 ln, out vec3 wn ) {
	vec4 wp = vec4( lp, 1.0 );
	vec3 n = ln;
	#ifdef USE_INSTANCING
		wp = instanceMatrix * wp;
		mat3 rkIm = mat3( instanceMatrix );
		n = rkIm * ( n / vec3( dot( rkIm[ 0 ], rkIm[ 0 ] ), dot( rkIm[ 1 ], rkIm[ 1 ] ), dot( rkIm[ 2 ], rkIm[ 2 ] ) ) );
	#endif
	wp = modelMatrix * wp;
	wn = normalize( mat3( modelMatrix ) * n );
	float side = 1.0 - abs( wn.y );
	if ( aRock.w > 0.0 && side > 0.05 ) {
		float u = rkStrataY( wp.xyz ) / RK_PERIOD;
		float h = textureLod( tRkHard, vec2( u, rkRow( aRock.x ) ), 0.0 ).g;
		wp.xz += normalize( wn.xz + 1e-5 ) * ( h - 0.5 ) * uRkLedge * aRock.w * side;
	}
	return wp;
}
`;

const DEPTH_PROJECT = /* glsl */ `
vec3 rkWn;
vec4 rkW = rkWorld( transformed, normal, rkWn );
vec4 mvPosition = viewMatrix * rkW;
gl_Position = projectionMatrix * mvPosition;
`;

const STD_VERT_PARS = /* glsl */ `
${VERT_PARS}
attribute vec4 aRockAO;
#ifdef RK_PAVE
uniform vec3 uRkPaveC;
#endif
varying vec3 vRkW;
varying vec3 vRkN;
varying vec4 vRkRock;
varying vec4 vRkAO;
`;

const STD_PROJECT = /* glsl */ `
vec3 rkWn;
vec4 rkW = rkWorld( transformed, objectNormal, rkWn );
vRkW = rkW.xyz;
vRkN = rkWn;
vRkRock = aRock;
vRkAO = aRockAO;
#ifdef RK_PAVE
${PAVE_SINK}
vRkW = rkW.xyz;
#endif
vec4 mvPosition = viewMatrix * rkW;
gl_Position = projectionMatrix * mvPosition;
`;

const FRAG_PARS = /* glsl */ `
/** Height gradient left by the last rkStone calls (world xz), summed over the layers. */
vec2 rkStoneG = vec2( 0.0 );
vec3 rkHash32( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
	q += dot( q, q.yxz + 33.33 );
	return fract( ( q.xxy + q.yzz ) * q.zyx );
}
// One angular stone in the (cell) metre cell at p. x cover, y tone 0..1, w shade ring at its foot.
// keep: share of cells that hold a stone. Past the point where a stone is a pixel or two the
// layer turns into its mean.
vec4 rkStone( vec2 p, float cell, float keep, float fw ) {
	float w = fw / cell;
	float k = 1.0 - smoothstep( 0.12, 0.4, w );
	vec4 mean = vec4( 0.3 * keep, 0.5, 0.0, 0.15 * keep );
	if ( k <= 0.0 ) return mean;
	vec2 q = p / cell;
	vec3 h = rkHash32( floor( q ) + 11.7 );
	vec3 h2 = rkHash32( floor( q ) + 71.3 );
	if ( h2.z > keep ) return mean * ( 1.0 - k );
	float s = mix( 0.14, 0.36, h.z * h.z );
	vec2 d = fract( q ) - 0.5 - ( h.xy - 0.5 ) * ( 1.0 - 2.5 * s );
	float ca = cos( 6.283 * h2.x ), sa = sin( 6.283 * h2.x );
	vec2 e = vec2( ca * d.x + sa * d.y, ca * d.y - sa * d.x );
	e.y *= 1.05 + 0.75 * h2.y;
	// Irregular five-sided outline: the farthest of its planes.
	vec3 f = vec3( e.x, dot( e, vec2( 0.26, 0.97 ) ), dot( e, vec2( -0.71, 0.70 ) ) * ( 0.85 + 0.35 * h.x ) );
	vec2 f2 = vec2( dot( e, vec2( 0.42, -0.91 ) ) * ( 0.85 + 0.35 * h.y ), dot( e, vec2( -0.93, -0.37 ) ) );
	float r = max( max( f.x, max( f.y, f.z ) ), max( f2.x, f2.y ) );
	float aa = 0.6 * w + 0.015;
	float cov = 1.0 - smoothstep( s - aa, s + aa, r );
	float ring = 1.0 - smoothstep( s, s * 1.55 + 0.03, r );
	rkStoneG -= normalize( d + 1e-5 ) * cov * smoothstep( 0.35 * s, s, r ) * 0.9 * k;
	rkStoneG += ( h2.xy - 0.5 ) * 0.7 * cov * k;
	return mix( mean, vec4( cov, h2.y, 0.0, ring ), k );
}
uniform sampler2D tRkStrata;
uniform sampler2D tRkHard;
uniform sampler2D tRkDetail;
uniform sampler2D tRkMacro;
uniform sampler2D tRkNoise;
uniform sampler2D tRkMicro;
#ifdef RK_PAVE
${paveJointFn(JOINT_A, JOINT_B)}
#define RK_Y1_GAIN ${MICRO_SLOPE.toFixed(1)}
#else
#define RK_Y1_GAIN 8.0
#endif
#ifdef RK_HOLE
uniform vec4 uRkHole;
#endif
uniform sampler2D tRkSand;
uniform vec4 uRkCap[ ${PALETTE_SLOTS} ];
uniform float uRkFacet;
uniform float uRkMode;
uniform float uRkSandiness;
uniform vec3 uRkTint;
varying vec3 vRkW;
varying vec3 vRkN;
varying vec4 vRkRock;
varying vec4 vRkAO;
${ROCK_GLSL}
float rkFade( float fp, float lambda ) { return 1.0 - smoothstep( 0.25, 0.6, fp / lambda ); }
vec3 rkSlope( vec4 t ) { return vec3( ( t.xy - 0.5 ) * 8.0, 0.0 ); }
`;

// Replaces <map_fragment>: albedo, roughness, occlusion and the perturbed world normal.
const FRAG_MAIN = /* glsl */ `
vec3 rkP = vRkW;
#ifdef RK_HOLE
if ( rkP.x > uRkHole.x && rkP.x < uRkHole.z && rkP.z > uRkHole.y && rkP.z < uRkHole.w ) discard;
#endif
float rkTintK = 1.0 + vRkRock.x - floor( vRkRock.x + 0.5 );
vec3 rkDx = dFdx( rkP );
vec3 rkDy = dFdy( rkP );
vec3 rkNs = normalize( vRkN );
vec3 rkNf = normalize( cross( rkDx, rkDy ) );
rkNf *= dot( rkNf, rkNs ) < 0.0 ? -1.0 : 1.0;
vec3 rkN0 = normalize( mix( rkNs, rkNf, uRkFacet ) );
float rkFp = max( max( length( rkDx ), length( rkDy ) ), 1e-5 );
float rkDist = length( cameraPosition - rkP );

// Strata band (LUT with a clamped footprint so mips never mix palette rows).
float rkSy = rkStrataY( rkP );
float rkU = rkSy / RK_PERIOD;
#ifndef RK_PAVE
// v2-props S2: beds are not ruled lines: they wander +-0.4 m over 20 to 120 m.
rkU += ( 0.28 * sin( rkP.x * 0.053 + 1.3 * sin( rkP.z * 0.037 ) ) + 0.12 * sin( rkP.z * 0.11 + rkP.x * 0.071 ) ) / RK_PERIOD;
#endif
#ifdef RK_PAVE
// v2-props B1.4: no ruled stripes on a sheet. On flat-lying plates the bed coordinate is
// compressed 3x and wanders with a broad noise, so a sloping slab is one or two colours in
// soft patches; the beds still show as bands on risers and steep faces.
float rkPf = smoothstep( 0.72, 0.88, rkN0.y );
rkU = mix( rkU, ( rkSy * 0.3 + 1.2 * sin( rkP.x * 0.061 + 1.7 * sin( rkP.z * 0.043 ) ) * sin( rkP.z * 0.057 + 0.9 ) ) / RK_PERIOD, rkPf );
#endif
float rkDu = clamp( max( abs( dFdx( rkU ) ), abs( dFdy( rkU ) ) ), 0.0, 15.0 / ${STRATA_SIZE.toFixed(1)} );
float rkV = rkRow( vRkRock.x );
vec4 rkBand = textureGrad( tRkStrata, vec2( rkU, rkV ), vec2( rkDu, 0.0 ), vec2( 0.0 ) );
vec4 rkHd = textureGrad( tRkHard, vec2( rkU, rkV ), vec2( rkDu, 0.0 ), vec2( 0.0 ) );

// Triplanar detail at two incommensurate scales; side faces follow the beds.
vec3 rkTw = pow( abs( rkN0 ), vec3( 4.0 ) );
rkTw /= rkTw.x + rkTw.y + rkTw.z;
const float rkS1 = 1.0 / ${DETAIL_TILE_M.toFixed(2)};
const float rkS2 = 1.0 / 17.3;
vec4 rkX1 = texture2D( tRkDetail, vec2( rkP.z, rkSy ) * rkS1 );
#ifdef RK_PAVE
// Rock ground: the micro tile at two scales (2.6 m, and 0.83 m turned by 35 degrees), the
// first one's strength varied by a broad noise, so nothing repeats every 2.6 m.
vec4 rkY1 = texture2D( tRkMicro, rkP.xz * rkS1 + 0.23 );
vec4 rkY1b = texture2D( tRkMicro, mat2( 0.819, -0.574, 0.574, 0.819 ) * rkP.xz / 0.83 + 0.61 );
float rkF0 = rkFade( rkFp, 0.011 );
float rkY1k = 1.0 + 0.45 * sin( rkP.x * 0.83 + 1.3 * sin( rkP.z * 0.61 ) ) * sin( rkP.z * 0.71 + 1.7 * sin( rkP.x * 0.47 ) );
rkY1.xy = 0.5 + ( rkY1.xy - 0.5 ) * rkY1k + mat2( 0.819, 0.574, -0.574, 0.819 ) * ( rkY1b.xy - 0.5 ) * 0.7 * rkF0;
rkY1.b += ( rkY1b.b - 0.5 ) * 0.3 * rkF0;
rkY1.a = max( rkY1.a * rkY1k, rkY1b.a * 0.6 * rkF0 );
#else
vec4 rkY1 = texture2D( tRkDetail, rkP.xz * rkS1 );
#endif
vec4 rkZ1 = texture2D( tRkDetail, vec2( rkP.x, rkSy ) * rkS1 );
vec4 rkX2 = texture2D( tRkMacro, vec2( rkP.z, rkSy ) * rkS2 + 0.37 );
vec4 rkY2 = texture2D( tRkMacro, rkP.xz * rkS2 + 0.61 );
vec4 rkZ2 = texture2D( tRkMacro, vec2( rkP.x, rkSy ) * rkS2 + 0.17 );
float rkF1 = rkFade( rkFp, 0.03 );
float rkF2 = rkFade( rkFp, 0.2 );
float rkF3 = rkFade( rkFp, 1.2 );
vec2 rkSx = ( rkX1.xy - 0.5 ) * 8.0 * rkF1 + ( rkX2.xy - 0.5 ) * 8.0 * rkF2 * 0.8;
vec2 rkSyy = ( rkY1.xy - 0.5 ) * RK_Y1_GAIN * rkF1 + ( rkY2.xy - 0.5 ) * 8.0 * rkF2 * 0.8;
vec2 rkSz = ( rkZ1.xy - 0.5 ) * 8.0 * rkF1 + ( rkZ2.xy - 0.5 ) * 8.0 * rkF2 * 0.8;
vec3 rkG = rkTw.x * vec3( 0.0, rkSx.y, rkSx.x ) + rkTw.y * vec3( rkSyy.x, 0.0, rkSyy.y ) + rkTw.z * vec3( rkSz.x, rkSz.y, 0.0 );
float rkH1 = rkX1.b * rkTw.x + rkY1.b * rkTw.y + rkZ1.b * rkTw.z;
float rkH2 = rkX2.b * rkTw.x + rkY2.b * rkTw.y + rkZ2.b * rkTw.z;
float rkCav = ( rkX1.a * rkTw.x + rkY1.a * rkTw.y + rkZ1.a * rkTw.z ) * mix( 0.35, 1.0, rkF1 )
	+ ( rkX2.a * rkTw.x + rkY2.a * rkTw.y + rkZ2.a * rkTw.z ) * 0.6 * mix( 0.4, 1.0, rkF2 );
float rkDh = mix( 0.5, rkH1, rkF1 ) * 0.5 + rkH2 * 0.5;

// Broad tonal noise so big faces are never uniform.
vec4 rkN1 = texture2D( tRkNoise, rkP.xz / 90.0 + rkP.y / 400.0 );
vec4 rkN2 = texture2D( tRkNoise, rkP.xz / 23.0 + vec2( rkP.y / 31.0, 0.0 ) );
float rkSide = 1.0 - smoothstep( 0.35, 0.75, abs( rkN0.y ) );

// Talus aprons (aRock.w < 0): rubble and sand, no strata bands.
float rkTalus = vRkRock.w < -0.5 ? 1.0 : 0.0;
// v2-props M1 6.3: nothing on the apron may follow a bed (per-bed tone, varnish, rims).
rkHd = mix( rkHd, vec4( 0.5 ), rkTalus );

// Lamination: fine grooves along the beds, only on true cliff faces (smooth geometric
// normal close to horizontal), faded before the grooves alias.
float rkLamPh = rkSy * 70.0 + 9.0 * rkN2.g + 4.0 * rkN1.r;
float rkLam = ( 1.0 - smoothstep( 0.8, 1.5, fwidth( rkLamPh ) ) ) * ( 1.0 - smoothstep( 0.2, 0.35, abs( rkNs.y ) ) ) * ( 1.0 - rkTalus );
#ifdef RK_PAVE
rkLam = 0.0;
#endif
rkG.y += cos( rkLamPh ) * 0.08 * rkLam * rkN2.b;

// Large relief (0.5..3 m bosses, scallops and spall scars) that survives to ~150 m.
vec4 rkBX = texture2D( tRkMacro, vec2( rkP.z, rkSy * 1.3 ) / 5.1 + 0.11 );
vec4 rkBY = texture2D( tRkMacro, rkP.xz / 5.1 + 0.53 );
vec4 rkBZ = texture2D( tRkMacro, vec2( rkP.x, rkSy * 1.3 ) / 5.1 + 0.29 );
float rkFB = rkFade( rkFp, 0.45 ) * ( 1.0 - 0.6 * rkTalus );
#ifdef RK_PAVE
rkFB *= 0.3;
#endif
rkG += ( rkTw.x * vec3( 0.0, rkBX.y - 0.5, rkBX.x - 0.5 ) + rkTw.y * vec3( rkBY.x - 0.5, 0.0, rkBY.y - 0.5 ) + rkTw.z * vec3( rkBZ.x - 0.5, rkBZ.y - 0.5, 0.0 ) ) * 8.0 * 3.4 * rkFB;
float rkBH = rkBX.b * rkTw.x + rkBY.b * rkTw.y + rkBZ.b * rkTw.z;
rkDh = mix( rkDh, rkDh * 0.6 + rkBH * 0.4, rkFB );

// Half-metre noise: patina patches, and the width of pavement cracks along their length.
vec4 rkN3 = texture2D( tRkNoise, rkP.xz / 3.7 + 0.3 );
#ifndef RK_PAVE
// v2-props S2 7.1: the 0.9 m micro tile (grain, pits, hairline partings) on cliff and
// boulder faces inside 12 m, on the dominant axis only (one fetch, skipped beyond 12 m),
// its v axis the bent beds so partings follow them. Gradients taken outside the branch.
float rkMk = 1.0 - smoothstep( 6.0, 12.0, rkDist );
float rkMy = step( max( rkTw.x, rkTw.z ), rkTw.y );
float rkMx = ( 1.0 - rkMy ) * step( rkTw.z, rkTw.x );
vec2 rkMuv = ( rkMy > 0.5 ? rkP.xz : vec2( rkMx > 0.5 ? rkP.z : rkP.x, rkSy ) ) / 0.9 + 0.37;
vec2 rkMdx = dFdx( rkMuv );
vec2 rkMdy = dFdy( rkMuv );
vec4 rkM = vec4( 0.5, 0.5, 0.5, 0.0 );
if ( rkMk > 0.001 ) rkM = textureGrad( tRkMicro, rkMuv, rkMdx, rkMdy );
rkMk *= rkFade( rkFp, 0.02 );
vec2 rkMs = ( rkM.xy - 0.5 ) * 8.0 * 0.6 * rkMk;
rkG += rkMy * vec3( rkMs.x, 0.0, rkMs.y ) + rkMx * vec3( 0.0, rkMs.y, rkMs.x ) + ( 1.0 - rkMy - rkMx ) * vec3( rkMs.x, rkMs.y, 0.0 );
rkCav += rkM.a * 0.6 * rkMk;
#endif
#ifdef RK_PAVE
// Pits and grain shade only up close: beyond 6 m they would stipple the ground.
rkCav *= 1.0 - 0.85 * smoothstep( 5.0, 12.0, rkDist );
// Joints as real cracks (look-props P2, rockLook/pavementLook.js); no shoulder band.
${PAVE_JOINT}
#endif

vec3 rkAlb;
float rkRough;
float rkSandAmt = 0.0;
float rkVarn = 0.0;
float rkTalGap = 0.0;
float rkTalSand = 0.0;
float rkSfw = fwidth( rkP.x ) + fwidth( rkP.z ); // (outside the branch)
float rkHAbove = vRkAO.z > 0.0 ? vRkAO.z - 1.0 : rkP.y - vRkRock.y;
vec3 rkSandCol = texture2D( tRkSand, ( rkP.xz + ${SAND_MAP_HALF.toFixed(1)} ) / ${(2 * SAND_MAP_HALF).toFixed(1)} ).rgb;
if ( uRkMode < 1.5 ) {
	// Sandstone strata (mode 0) or basalt-capped beds (mode 1).
	rkAlb = rkBand.rgb;
	if ( rkTalus > 0.5 ) {
		// Rubble of the cliff above: the section's mean colour, mottled per clast, greyer.
		vec3 rkBedA = textureLod( tRkStrata, vec2( 0.13, rkV ), 4.0 ).rgb;
		vec3 rkBedB = textureLod( tRkStrata, vec2( 0.38, rkV ), 4.0 ).rgb;
		vec3 rkBedC = textureLod( tRkStrata, vec2( 0.63, rkV ), 4.0 ).rgb;
		vec3 rkBedD = textureLod( tRkStrata, vec2( 0.88, rkV ), 4.0 ).rgb;
		vec3 rkMean = ( rkBedA + rkBedB + rkBedC + rkBedD ) * 0.25;
		// v2-join: angular stones of three sizes lying in fines, part sunk (the cellular noise of
		// review 2 covered the whole apron with one size of round cell and read as an animal hide).
		// ALU only: one hashed stone a cell, no neighbour search, each layer gone before it aliases.
		vec4 rkStA = rkStone( rkP.xz + 0.5 * ( rkN2.rg - 0.5 ), 1.35, 0.3 + 0.4 * rkN2.g, rkSfw );
		vec2 rkSg = rkStoneG;
		rkStoneG = vec2( 0.0 );
		const mat2 rkSmB = mat2( 0.83, -0.56, 0.56, 0.83 );
		vec4 rkStB = rkStone( rkP.xz * rkSmB + 7.3, 0.47, 0.35 + 0.45 * rkN2.b, rkSfw );
		rkSg = mix( rkSg + rkSmB * rkStoneG, rkSg, rkStA.x );
		rkStoneG = vec2( 0.0 );
		const mat2 rkSmC = mat2( 0.45, 0.89, -0.89, 0.45 );
		vec4 rkStC = rkStone( rkP.xz * rkSmC + 3.1, 0.17, 0.6, rkSfw );
		rkStoneG = rkSg + rkSmC * rkStoneG * ( 1.0 - max( rkStA.x, rkStB.x ) );
		// Fines: weathered cliff grit and drift sand, in broad patches.
		vec3 rkFines = mix( rkSandCol, rkMean * 0.8, 0.3 + 0.4 * smoothstep( 0.35, 0.65, rkN2.r ) ) * ( 0.86 + 0.28 * rkN3.g );
		vec3 rkStoneC = max( mix( vec3( dot( rkMean, vec3( 0.2126, 0.7152, 0.0722 ) ) ), rkMean, 1.2 ), 0.0 );
		// Shade in the ring where a stone meets the ground (w), then the stone over it (x).
		rkAlb = rkFines * ( 1.0 - 0.3 * rkStC.w );
		// (each larger stone keeps the colour of the bed it fell from: red, cream or brown)
		#define RK_BED( y ) mix( rkStoneC, fract( ( y ) * 7.31 ) < 0.3 ? rkBedA : fract( ( y ) * 7.31 ) < 0.55 ? rkBedB : fract( ( y ) * 7.31 ) < 0.8 ? rkBedC : rkBedD, 0.85 * min( 1.0, abs( ( y ) - 0.5 ) * 10.0 ) )
		rkAlb = mix( rkAlb, rkStoneC * ( 0.5 + 0.55 * rkStC.y ), rkStC.x );
		rkAlb *= 1.0 - 0.4 * rkStB.w;
		rkAlb = mix( rkAlb, RK_BED( rkStB.y ) * ( 0.45 + 0.65 * rkStB.y ), rkStB.x );
		rkAlb *= 1.0 - 0.45 * rkStA.w;
		rkAlb = mix( rkAlb, RK_BED( rkStA.y ) * ( 0.5 + 0.6 * rkStA.y ), rkStA.x );
		rkTalGap = max( rkStA.w * ( 1.0 - rkStA.x ), 0.8 * rkStB.w * ( 1.0 - max( rkStA.x, rkStB.x ) ) );
		float rkBare = 1.0 - max( max( rkStA.x, rkStB.x ), rkStC.x );
		rkTalSand = rkBare * smoothstep( 0.45, 0.7, rkN2.g );
		// Broken edges catch the light: the face tilts out at the rim, a flat facet on top.
		rkG.xz *= 1.0 - 0.6 * rkBare;
		rkG.xz += rkStoneG * ( 1.0 - 0.8 * rkTalSand );
	}
	#ifdef RK_PAVE
	// Weathered pavement: a thin ochre skin with the red bed colour showing through, per-plate
	// tone (kept well away from the sand's hue and value so rock ground reads as rock).
	float rkPl = dot( rkAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
	rkAlb = mix( rkAlb, vec3( 0.6, 0.35, 0.2 ) * ( 0.75 + 0.6 * rkPl / 0.2 ) * 0.62, 0.3 );
	// (v2-props S1: plates differ in value: applied after the dust coat, see below)
	#endif
	rkAlb *= 1.0 + 0.04 * sin( rkLamPh ) * rkLam;
	// Colour along a bed varies (look-props P1c): each bed picks its own mix of two broad noises.
	rkAlb *= 0.88 + 0.24 * mix( rkN1.r, rkN1.b, fract( rkHd.a * 7.31 ) );
	rkAlb *= 0.78 + 0.44 * rkDh;
	rkAlb *= 0.88 + 0.24 * rkN1.r;
	#ifdef RK_PAVE
	rkAlb /= 0.88 + 0.24 * rkN1.r;
	rkAlb *= 0.95 + 0.1 * rkN1.r;
	#endif
	rkAlb *= mix( 1.0, 0.86 + 0.28 * rkN2.b, rkSide );
	vec4 rkCapC = uRkCap[ int( vRkRock.x + 0.5 ) ];
	if ( rkCapC.w > 0.0 && vRkRock.z > 30.0 ) {
		float rkCapK = smoothstep( 0.84, 0.88, ( rkP.y - vRkRock.y ) / vRkRock.z + 0.02 * ( rkN2.r - 0.5 ) );
		rkAlb = mix( rkAlb, rkCapC.rgb * ( 0.8 + 0.4 * rkDh ), rkCapK );
	}
	// Desert varnish: dark streaks running down from hard beds on steep faces.
	float rkHc = rkP.x * rkTw.z + rkP.z * rkTw.x + ( rkP.x + rkP.z ) * rkTw.y;
	float rkStreak = texture2D( tRkNoise, vec2( rkHc * 0.09, rkSy * 0.004 ) ).g * 0.65 + texture2D( tRkNoise, vec2( rkHc * 0.31, rkSy * 0.012 ) ).b * 0.35;
	rkVarn = smoothstep( 0.48, 0.72, rkStreak + 0.25 * rkHd.b ) * rkSide * ( 0.45 + 0.55 * rkHd.b );
	#ifdef RK_PAVE
	rkAlb = mix( rkAlb, rkAlb * vec3( 0.34, 0.27, 0.24 ), rkVarn * 0.55 );
	#else
	// v2-props S2 7.2: desert varnish, brown-black and a little glossy, in curtains down the
	// faces (stronger where the streak noise is long).
	rkVarn *= 1.0 - rkTalus;
	rkAlb = mix( rkAlb, rkAlb * vec3( 0.3, 0.23, 0.2 ), rkVarn * 0.72 );
	#endif
	// Pale bleached rims on the harder beds.
	rkAlb *= 1.0 + 0.08 * ( rkHd.a - 0.5 ) * rkSide;
	// Weathered tops: bleached toward the sand tone, mottled with dark patina.
	float rkTop = smoothstep( 0.55, 0.9, rkN0.y );
	float rkBl = dot( rkAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
	// (toward the ground's sand tone, not toward white: pale caps on boulders read as snow)
	vec3 rkBleach = mix( rkAlb, mix( rkBl * vec3( 1.5, 1.22, 1.0 ) * 1.2, rkSandCol * 1.05, 0.6 ), 0.5 ) * ( 0.92 + 0.16 * rkN2.g );
	#ifdef RK_PAVE
	rkAlb = mix( rkAlb, rkBleach, rkTop * 0.3 );
	#else
	rkAlb = mix( rkAlb, rkBleach, rkTop * 0.8 );
	#endif
	float rkPat = rkN3.g * 0.7 + rkN2.r * 0.4;
	float rkPatina = smoothstep( 0.6, 0.8, rkPat ) * rkTop;
	#ifdef RK_PAVE
	// Pavement: sparse ragged patches of dark lichen and manganese, 0.2-0.6 m, in a few areas
	// (ragged at the scale of the grain; the old Voronoi dots read as stippling at distance).
	float rkSpot = smoothstep( 0.6, 0.68, rkN3.g * 0.6 + rkN3.b * 0.4 + 0.25 * ( rkY1.b - 0.5 ) * rkF1 );
	rkPatina = rkSpot * smoothstep( 0.5, 0.7, rkN1.g ) * smoothstep( 0.45, 0.6, rkN2.b ) * rkTop;
	rkAlb = mix( rkAlb, rkAlb * vec3( 0.5, 0.44, 0.4 ), rkPatina * 0.55 );
	// Grain: light and dark grains as a fine speckle of the colour, up close.
	rkAlb *= 1.0 + ( 0.45 * ( rkY1b.b - 0.5 ) - 0.15 * rkY1b.a ) * rkF0 + 0.22 * ( rkY1.b - 0.5 ) * rkF1;
	// Mineral staining at the scale of a hand to a stride.
	rkAlb *= 0.9 + 0.2 * rkN3.g;
	// v2-props S1 4.3: plate-top patina. A purple-brown varnish (25-40% darker, glossier) over
	// roughly half of each plate in patches, worn back to fresh pale rock on convex edges;
	// wind-blown dust in the concavities and pits. Noon rock is no longer one orange.
	rkVp = smoothstep( 0.4, 0.6, rkN2.r * 0.5 + rkN3.b * 0.35 + 0.3 * ( rkJ.z - 0.5 ) + 0.15 * rkN1.g );
	rkVp *= ( 1.0 - 0.85 * clamp( vRkAO.y * 1.4, 0.0, 1.0 ) ) * rkTop;
	rkAlb = mix( rkAlb, rkAlb * vec3( 0.52, 0.45, 0.47 ), rkVp * ( 0.8 + 0.2 * rkN3.g ) );
	// Fresh pale breaks where a flake has come off (no varnish yet), in a few patches.
	rkAlb *= 1.0 + 0.24 * smoothstep( 0.6, 0.68, rkN3.r * 0.7 + rkN2.g * 0.3 ) * ( 1.0 - rkVp );
	// v2-props S1 4.3: grain as colour (+-8% at 2-5 mm) and lamination lines along the beds,
	// ALU only, faded out before they alias.
	float rkGrK = rkFade( rkFp, 0.004 );
	if ( rkGrK > 0.0 ) {
		vec2 rkGq = floor( rkP.xz / 0.0035 );
		float rkGr = fract( sin( dot( rkGq, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
		float rkLm = smoothstep( 0.82, 1.0, sin( rkSy * 523.6 + 3.0 * rkN3.g ) ) * smoothstep( 0.3, 0.7, rkN2.r );
		rkAlb *= 1.0 + rkGrK * ( 0.16 * ( rkGr - 0.5 ) - 0.07 * rkLm );
	}
	rkAlb = mix( rkAlb, mix( rkAlb, vec3( dot( rkAlb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.2 ) * 1.18, clamp( vRkAO.y * 1.4, 0.0, 1.0 ) * 0.5 );
	float rkDust = clamp( vRkAO.x * 1.6 + 0.6 * clamp( rkY1.a - 0.25, 0.0, 1.0 ) * rkF1, 0.0, 1.0 );
	rkAlb = mix( rkAlb, rkSandCol * 0.92, rkDust * 0.35 );
	#else
	rkAlb = mix( rkAlb, rkAlb * vec3( 0.6, 0.52, 0.47 ), rkPatina * 0.35 );
	// v2-props S2: grain (+-8% value, pits darker) up close.
	rkAlb *= 1.0 + ( 0.32 * ( rkM.b - 0.5 ) - 0.18 * rkM.a ) * rkMk;
	// S2 7.2: the lowest 2 m are sand-blasted: paler, no varnish.
	float rkBlast = ( 1.0 - smoothstep( 1.2, 2.4, rkHAbove ) ) * ( 1.0 - rkTalus );
	rkAlb = mix( rkAlb, rkAlb * vec3( 1.16, 1.13, 1.1 ), rkBlast );
	rkVarn *= 1.0 - rkBlast;
	#endif
	rkRough = mix( 0.9 - 0.12 * rkHd.a, 0.58, rkVarn );
} else if ( uRkMode < 2.5 ) {
	// Bone: bleached on top, grain, cellular pitting.
	rkAlb = mix( vec3( 0.69, 0.6, 0.43 ), vec3( 0.84, 0.79, 0.65 ), smoothstep( 0.2, 0.9, rkN0.y ) );
	rkAlb = mix( rkAlb, vec3( 0.33, 0.26, 0.16 ), rkCav * 0.5 );
	rkAlb *= 0.85 + 0.3 * rkDh;
	rkRough = 0.82;
} else if ( uRkMode < 3.5 ) {
	// Ruin masonry: pale ashlar with course joints every 0.55 m.
	rkAlb = vec3( 0.61, 0.5, 0.32 ) * ( 0.82 + 0.36 * rkDh ) * ( 0.9 + 0.2 * rkN2.r );
	float rkJoint = 1.0 - smoothstep( 0.0, 0.02, abs( fract( rkP.y / 0.55 ) - 0.5 ) - 0.48 );
	rkAlb *= 1.0 - 0.5 * rkJoint * rkSide;
	rkRough = 0.88;
} else if ( uRkMode > 4.5 ) {
	// Salt crystals: clear-white, glinting faces (roughness 0.15).
	rkAlb = vec3( 0.86, 0.85, 0.82 ) * ( 0.92 + 0.08 * rkN2.g );
	rkRough = 0.15;
} else {
	// Salt crust.
	rkAlb = vec3( 0.84, 0.81, 0.74 ) * ( 0.9 + 0.12 * rkDh );
	rkRough = 0.5;
}
rkAlb *= uRkTint * rkTintK;

// Sand: settles on up-facing surfaces and ledges, banks against the foot of the rock.
float rkUp = rkN0.y + 0.35 * ( rkDh - 0.5 ) + 0.3 * ( rkN1.g - 0.5 );
// The sand bank scales with the rock: small stones keep their colour (spec 3.2).
float rkBank = min( 1.3 + 1.6 * rkN2.r, max( 0.04, 0.3 * vRkRock.z ) );
float rkSandBase = ( 1.0 - smoothstep( 0.0, rkBank, rkHAbove ) ) * ( 1.0 - 0.8 * rkTalus * ( 1.0 - rkTalSand ) ); // (v2-props review 2: an apron is its own ground: sand only between clasts)
float rkLow = ( 1.0 - rkH2 ) * 0.7 + rkN1.b * 0.5;
rkSandAmt = smoothstep( 0.62, 0.9, rkUp ) * smoothstep( 0.45, 0.85, rkLow ) + rkSandBase * smoothstep( -0.2, 0.3, rkN0.y );
// (v2-props M1 6.3: sand in patches between the clasts, so the apron reads as debris.)
rkSandAmt += rkTalus * smoothstep( 0.55, 0.85, rkN0.y + 0.5 * ( rkN1.g - 0.5 ) + 0.4 * ( rkN2.b - 0.5 ) ) * 0.75 * ( 0.12 + 0.88 * rkTalSand ) // (v2-props review 2: in the gaps)
	* ( 1.0 - 0.6 * smoothstep( 0.35, 0.65, texture2D( tRkNoise, rkP.xz / 1.7 ).a + 0.3 * ( rkN3.g - 0.5 ) ) );
#ifndef RK_PAVE
// v2-props S2 7.3: sand caught on ledges and benches (up-facing rock above about 40 deg).
rkSandAmt += ( 1.0 - rkTalus ) * smoothstep( 0.72, 0.86, rkNs.y + 0.14 * ( rkN2.g - 0.5 ) + 0.08 * ( rkN3.r - 0.5 ) ) * 0.8;
#endif
#ifdef RK_PAVE
rkSandAmt = smoothstep( 0.75, 0.95, rkUp ) * smoothstep( 0.8, 1.0, rkLow ) * 0.35;
rkSandAmt += rkShoulder * smoothstep( 0.4, 0.7, rkN1.g + 0.3 * rkN2.b ) * 0.55 * smoothstep( 0.6, 0.85, rkN0.y );
rkSandAmt += rkFill;
#endif
rkSandAmt = clamp( rkSandAmt * vRkAO.w * uRkSandiness, 0.0, 1.0 );
#ifdef RK_PAVE
// v2-props B1.1/3: drift sand over the pavement edge, and dust on the plate tops (more with
// distance, so pavement and the sand beside it are close in value at noon).
rkSandAmt = max( rkSandAmt, rkCover );
// (v2-props S1 F3: the dust in a joint's hollow lies in pockets 0.5-2 m long along it, so
// a master joint is not one tan ribbon of constant width.)
float rkPocket = mix( 0.0, 1.0, smoothstep( 0.4, 0.65, fract( sin( floor( rkS / 1.3 ) * 47.3 + 0.7 ) * 2537.1 ) * 0.7 + rkN3.b * 0.5 ) );
// (v2-props review 2: a thinner coat, and none in an open crack: the master joint read as a tan ribbon)
rkSandAmt = max( rkSandAmt, ( 0.07 + 0.2 * clamp( vRkAO.x * 2.0, 0.0, 1.0 ) * rkPocket + 0.22 * smoothstep( 25.0, 150.0, rkDist ) ) * smoothstep( 0.8, 0.95, rkN0.y ) * ( 1.0 - rkCrack * ( 1.0 - rkFill ) ) );
#endif
vec3 rkSandC = rkSandCol * ( 0.9 + 0.2 * rkN2.g );
rkAlb = mix( rkAlb, rkSandC, rkSandAmt );
#ifdef RK_PAVE
// v2-props review 2: plate value after the dust coat (before it, the coat flattened it): each
// plate +-26%, so the floor at noon is a mosaic of plates, not one even orange; fading toward
// the hand-over distance, and not on drift sand.
// Within a plate: weathering stains at a stride (0.5-2 m), +-17%, sharper-edged than the broad noise.
float rkStain = smoothstep( 0.38, 0.62, rkN3.g * 0.65 + rkN3.a * 0.2 + rkN2.b * 0.3 - 0.075 );
rkAlb *= mix( ( 0.74 + 0.52 * rkJ.z ) * mix( 1.0, 0.8, rkVp * ( 1.0 - rkSandAmt ) ) * ( 0.83 + 0.34 * rkStain ), 1.0, max( rkCover, smoothstep( 60.0, 150.0, rkDist ) ) );
#endif
#ifndef RK_PAVE
// v2-props S2 7.4: a dust coat fading up from the ground line to 0.8 m.
rkAlb = mix( rkAlb, rkSandCol * 0.88, ( 1.0 - smoothstep( 0.25, 0.8 + 0.3 * rkN2.b, rkHAbove ) ) * 0.5 * ( 1.0 - rkTalus ) );
#endif
rkRough = mix( rkRough, 0.95, rkSandAmt );

// Edge wear: convex edges paler and less saturated.
float rkConvex = clamp( vRkAO.y, 0.0, 1.0 ) * ( 1.0 - rkSandAmt );
float rkLum = dot( rkAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
rkAlb = mix( rkAlb, mix( rkAlb, vec3( rkLum ), 0.15 ) * 1.14, rkConvex );

// Occlusion: baked crevices, ground contact, fine cavities.
float rkAO = 1.0 - 0.8 * clamp( vRkAO.x, 0.0, 1.0 );
rkAO *= mix( 0.5, 1.0, smoothstep( 0.0, 1.6, rkHAbove ) );
rkAO *= 1.0 - 0.45 * clamp( rkCav, 0.0, 1.0 ) * ( 1.0 - rkSandAmt );
rkAO *= 1.0 - 0.45 * rkTalGap * ( 1.0 - rkSandAmt ); // v2-props review 2: shadow between clasts
rkRough = mix( rkRough, 0.96, clamp( rkCav, 0.0, 1.0 ) * 0.5 );
#ifndef RK_PAVE
// v2-props S2 7.4: the contact line where rock meets sand (0.3 m occlusion band).
rkAO *= mix( 0.7, 1.0, smoothstep( 0.0, 0.3, rkHAbove ) + rkTalus );
#endif
#ifdef RK_PAVE
rkAO = mix( 1.0, rkAO, 0.5 );
rkAO *= mix( 0.62, 1.0, 1.0 - rkShoulder * ( 1.0 - rkSandAmt ) );
${PAVE_POST}
${PAVE_FAR}
#endif
diffuseColor.rgb = rkAlb * mix( 1.0, rkAO, 0.55 );

vec3 rkGf = rkG * ( 1.0 - 0.75 * rkSandAmt );
vec3 rkNW = normalize( rkN0 - ( rkGf - dot( rkGf, rkN0 ) * rkN0 ) );
#ifdef RK_PAVE
${PAVE_NORMAL}
#endif
`;

const FRAG_NORMAL = /* glsl */ `
normal = normalize( ( viewMatrix * vec4( rkNW, 0.0 ) ).xyz );
`;

const FRAG_AO = /* glsl */ `
reflectedLight.indirectDiffuse *= rkAO;
reflectedLight.indirectSpecular *= rkAO;
`;

function patch(src, anchor, code, mode) {
  if (!src.includes(anchor)) {
    console.error(`[rockMaterial] shader anchor not found: ${anchor}`);
    return src;
  }
  return src.replace(anchor, mode === 'after' ? `${anchor}\n${code}` : code);
}

/**
 * Create a rock material. All rock materials share textures and most uniforms; each has
 * its own mode, tint and sandiness.
 * @param {import('../main.js').Ctx} ctx
 * @param {{ mode?: 'strata'|'basalt'|'bone'|'ruin'|'salt'|'crystal', color?: THREE.ColorRepresentation,
 *           sandiness?: number, hole?: boolean, pavement?: boolean }} [opts]  `hole`: discard
 *           fragments inside `userData.rockUniforms.uRkHole` (xz min, xz max), for outer
 *           pavement rings; `pavement`: joint cracks, buff weathered skin, no lamination
 * @returns {THREE.MeshStandardMaterial} with `userData.depthMaterial` for `customDepthMaterial`
 */
export function createRockMaterial(ctx, opts = {}) {
  const res = getRockResources(ctx.renderer);
  const modeName = opts.mode ?? 'strata';
  const own = {
    uRkMode: { value: MODES[modeName] ?? 0 },
    uRkSandiness: { value: opts.sandiness ?? (modeName === 'salt' || modeName === 'crystal' ? 0.2 : 1) },
    uRkTint: { value: new THREE.Color(opts.color ?? 0xffffff) },
    uRkHole: { value: new THREE.Vector4(0, 0, 0, 0) },
    // Far pavement ring: centre x, z and half size (rockLook/pavementLook.js setPaveRing).
    uRkPaveC: { value: new THREE.Vector3(0, 0, 1e6) },
  };
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0 });
  material.name = `sandwake-rock-${modeName}`;
  material.defines = {};
  if (opts.hole) material.defines.RK_HOLE = '';
  if (opts.pavement) material.defines.RK_PAVE = '';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, res.uniforms, own);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', STD_VERT_PARS, 'after');
    vs = patch(vs, '#include <project_vertex>', STD_PROJECT, 'replace');
    vs = patch(vs, '#include <worldpos_vertex>', 'vec4 worldPosition = rkW;', 'replace');
    shader.vertexShader = vs;
    let fs = shader.fragmentShader;
    fs = patch(fs, '#include <common>', FRAG_PARS, 'after');
    fs = patch(fs, '#include <map_fragment>', FRAG_MAIN, 'replace');
    fs = patch(fs, '#include <roughnessmap_fragment>', 'float roughnessFactor = rkRough;', 'replace');
    fs = patch(fs, '#include <normal_fragment_maps>', FRAG_NORMAL, 'replace');
    fs = patch(fs, '#include <aomap_fragment>', FRAG_AO, 'after');
    shader.fragmentShader = fs;
  };
  material.customProgramCacheKey = () => `sandwake-rock-8${opts.hole ? '-hole' : ''}${opts.pavement ? '-pave' : ''}`;
  material.userData.depthMaterial = res.depth;
  material.userData.rockUniforms = own;
  return material;
}

/**
 * Point a mesh's shadow pass at the rock depth material (so shadows include the ledges).
 * @param {THREE.Mesh} mesh
 * @param {THREE.Material} material a material from createRockMaterial
 */
export function useRockShadows(mesh, material) {
  if (material.userData.depthMaterial) mesh.customDepthMaterial = material.userData.depthMaterial;
}
