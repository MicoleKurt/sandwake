/**
 * Beacon stone and seam-glass materials (spec beacon-realism B1, B5, B7, B8).
 *
 * Stone: the imported shaft stone (dark, sand-blasted pale on the windward foot and on the
 * arrises, desert varnish run-off under the string courses, verdigris stain under the bronze)
 * or the site stone of the steps, kerb and paving. The surface comes from the shared masonry
 * array (structures/masonTex.js): each stone is broad-chiselled, claw-dressed or rubbed by its
 * hash, wind-eaten where it is worn, with bedding, blotches and its own tone over that. Site
 * stone carries its height over the sand and goes under it along a ragged line. No
 * self-lighting except where a lit seam actually throws light: the slot walls, the stone
 * beside the slot, the soffits above it and the bounce from the lit court on the lower shaft.
 * Every emissive is a display value divided by the exposure (bloom threshold 1.5 on that scale).
 *
 * Glass: the seam pieces, the niche grilles, the wake plates and the lantern throat. Pieces
 * light one by one as the fill passes them (staging.js `pieceBrightness`).
 *
 * Tiers (`ctx.quality.name`): Low 2 fetches per stone pixel (macro tone, masonry), Medium 3
 * (+ streaks for varnish and stain), High / Ultra 9 (+ bedding, blotches, a second layer,
 * crumbled arrises, trickles).
 * @module world/beaconLook/stoneMaterial
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';
import { masonUniform } from '../structures/masonTex.js';
import { MASON_GLSL } from '../structures/masonGlsl.js';

/** Tiling 32^3 RGBA value-noise texture (one fetch gives four smooth noises). */
let noiseTex = null;
export function getBeaconNoise() {
  if (noiseTex) return noiseTex;
  const N = 32;
  const data = new Uint8Array(N * N * N * 4);
  const rnd = mulberry32(0x6e015e);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(rnd() * 256);
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  noiseTex = t;
  return t;
}

/** Tier index from a quality preset name: 0 low, 1 medium, 2 high/ultra. */
export function tierOf(name) {
  return name === 'low' ? 0 : name === 'medium' ? 1 : 2;
}

export const NOISE_GLSL = /* glsl */ `
uniform highp sampler3D uNoise3;
vec4 swTex( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return texture( uNoise3, ( i + f + 0.5 ) * ( 1.0 / 32.0 ) );
}
vec3 swBump( vec3 surfPos, vec3 surfNorm, float h ) {
	vec3 dpx = dFdx( surfPos );
	vec3 dpy = dFdy( surfPos );
	vec3 r1 = cross( dpy, surfNorm );
	vec3 r2 = cross( surfNorm, dpx );
	float det = dot( dpx, r1 );
	vec3 grad = sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 );
	return normalize( abs( det ) * surfNorm - grad );
}
`;

export const VERT_PARS = /* glsl */ `
attribute vec3 aFace;
attribute vec4 aExtra;
attribute vec4 aBlk;
varying vec3 vFace;
varying vec4 vExtra;
varying vec4 vBlk;
varying vec3 vObj;
varying vec3 vObjN;
varying vec3 vWN;
varying vec3 vWPos;
`;

export const VERT_MAIN = /* glsl */ `
vFace = aFace;
vExtra = aExtra;
vBlk = aBlk;
vObj = position;
vObjN = objectNormal;
vWN = normalize( mat3( modelMatrix ) * objectNormal );
vWPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
`;

const FRAG_PARS = /* glsl */ `
varying vec3 vFace;
varying vec4 vExtra;
varying vec4 vBlk;
varying vec3 vObj;
varying vec3 vObjN;
varying vec3 vWN;
varying vec3 vWPos;
`;

const lin = (hex) => new THREE.Color(hex);

/**
 * Exposure/night uniforms by reference from the atmosphere, with a fallback (spec I-4).
 * @param {any} ctx
 */
export function atmoRefs(ctx) {
  const A = ctx?.world?.atmo?.uniforms;
  return {
    uExposure: A?.uExposure ?? { value: 1.2 },
    uNight: A?.uNight ?? { value: 0 },
    uSkyCol: A?.uSkyCol ?? { value: new THREE.Color(0.5, 0.6, 0.8) },
    uSkyE: A?.uSkyE ?? { value: 0.75 },
    uBounceCol: A?.uBounceCol ?? { value: new THREE.Color(0.5, 0.4, 0.3) },
    uFogHorizon: A?.uFogHorizon ?? { value: new THREE.Color(0.6, 0.6, 0.6) },
    uSunDir: A?.uSunDir ?? { value: new THREE.Vector3(0.3, 0.9, 0.3) },
  };
}

/**
 * Stone material.
 * The shaft itself ignores point lights (`pointLit: false`): the beacon light sits on the axis
 * inside it, so only the seam terms light the shaft; fallen blocks and the site stone take it.
 * @param {{ mode: 'shaft'|'site', pointLit?: boolean, tier: () => number, time: {value: number}, atmo: ReturnType<typeof atmoRefs>,
 *           sand: THREE.Color, site?: string, tint?: string, varnish?: number, salt?: number,
 *           race?: THREE.Vector3, H?: number, share?: any }} o
 */
export function createStoneMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  const shaft = o.mode === 'shaft';
  const pointLit = o.pointLit ?? !shaft;
  // A second material can share every uniform of another but its own LOD fade (cross-fade).
  const uniforms = o.share ? { ...o.share.userData.uniforms, uLodFade: { value: 0 } } : {
    uTime: o.time,
    uNoise3: { value: getBeaconNoise() },
    uExposure: o.atmo.uExposure,
    uFresh: { value: lin('#5A544C') },
    uBlast: { value: lin('#8D8474') },
    uVarnishCol: { value: lin('#3B342E') },
    uVerd: { value: lin('#6E9484') },
    uSite: { value: lin(o.site ?? '#A08C72') },
    uTint: { value: lin(o.tint ?? '#FFFFFF') },
    uSand: { value: o.sand },
    uLitCol: { value: lin('#9CFFE6') },
    uWind: { value: new THREE.Vector2(Math.cos(0.5236), Math.sin(0.5236)) },
    uVarnishK: { value: o.varnish ?? 1 },
    uSalt: { value: o.salt ?? 0 },
    uRace: { value: o.race ?? new THREE.Vector3(-99, -99, -99) },
    uFillY: { value: -1 },
    uSeamV: { value: 0 },
    uLit: { value: 0 },
    uBounce: { value: 0 },
    uCourtGlow: { value: 0 },
    uMason: masonUniform,
    uBounceCol: o.atmo.uBounceCol,
    uBounceK: { value: 0.55 },
    uSunDir: o.atmo.uSunDir ?? { value: new THREE.Vector3(0.3, 0.9, 0.3) },
    uLodFade: { value: 0 },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const defines = { ...(shader.defines || {}), SW_TIER: String(o.tier()) };
    defines[shaft ? 'SW_SHAFT' : 'SW_SITE'] = '';
    shader.defines = defines;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    if (!pointLit) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        THREE.ShaderChunk.lights_fragment_begin.replace('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0'),
      );
    }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${FRAG_PARS}
${NOISE_GLSL}
uniform float uTime;
uniform float uExposure;
uniform vec3 uFresh;
uniform vec3 uBlast;
uniform vec3 uVarnishCol;
uniform vec3 uVerd;
uniform vec3 uSite;
uniform vec3 uTint;
uniform vec3 uSand;
uniform vec3 uLitCol;
uniform vec2 uWind;
uniform float uVarnishK;
uniform float uSalt;
uniform vec3 uRace;
uniform float uFillY;
uniform float uSeamV;
uniform float uLit;
uniform float uBounce;
uniform float uCourtGlow;
${MASON_GLSL}
uniform vec3 uBounceCol;
uniform float uBounceK;
uniform vec3 uSunDir;
uniform float uLodFade;
float swBlast;
float swDust;
float swWear;
float swMortar;
float swCav;
vec2 swUV;
vec2 swSlope;
// 4x4 ordered dither for the LOD cross-fade (screen space).
float swB2( vec2 a ) {
	a = floor( a );
	return fract( a.x / 2.0 + a.y * a.y * 0.75 );
}
float swBayer( vec2 p ) {
	return swB2( 0.5 * p ) * 0.25 + swB2( p ) + 0.03125;
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	// LOD cross-fade: ordered dither in screen space (uLodFade > 0 fading out, < 0 fading in).
	if ( uLodFade != 0.0 ) {
		float swD = swBayer( gl_FragCoord.xy );
		if ( uLodFade > 0.0 ? swD < uLodFade : swD > 1.0 + uLodFade ) discard;
	}
	vec4 swN = swTex( vWPos * vec3( 0.32, 0.11, 0.32 ) );
	vec2 bu = vBlk.xy;
	vec2 bs = vExtra.zw;
	float hsh = vBlk.z;
	bool swBlock = bs.x > 0.05;
	vec3 swGN = normalize( vWN );
	// Surface coordinates in metres: block-local on dressed stones and slabs, planar elsewhere.
	if ( ! swBlock && dot( bu, bu ) < 1e-8 ) bu = abs( swGN.y ) > 0.7 ? vWPos.xz : vec2( dot( vWPos.xz, normalize( vec2( - swGN.z, swGN.x ) + 1e-5 ) ), vWPos.y );
	swUV = bu;
	float swUp = smoothstep( 0.55, 0.9, swGN.y );
	float swH2 = fract( hsh * 53.7 ), swH3 = fract( hsh * 91.3 );
	#ifdef SW_SHAFT
		vec2 nh = normalize( vWN.xz + vec2( 1e-5 ) );
		float windward = dot( nh, -uWind ) * ( 1.0 - abs( vWN.y ) );
		swBlast = ( 1.0 - smoothstep( 4.0, 10.0, vFace.y + ( swN.r - 0.5 ) * 3.0 ) ) * smoothstep( -0.2, 0.5, windward );
		swBlast = clamp( max( swBlast * 0.75, vFace.z * 0.75 ) + ( swN.g - 0.5 ) * 0.3, 0.0, 1.0 );
		swMortar = step( vBlk.w, -0.5 );
	#else
		swBlast = clamp( vFace.z * 0.7, 0.0, 1.0 );
		swMortar = 0.0;
	#endif
	// Middle scales: blotches of 0.25 to 0.7 m, and the bedding of each stone (its own tilt).
	#if SW_TIER >= 2
		vec4 swM = swTex( vWPos * 2.3 + 7.0 );
		vec4 swM2 = swTex( vWPos * 0.93 + 3.0 );
		float swBlot = ( swM.r - 0.5 ) * 0.55 + ( swM2.g - 0.5 ) * 0.75;
		float swBy = bu.y + bu.x * ( swH2 - 0.5 ) * 0.16;
		vec4 swL = swTex( vec3( bu.x * 0.23 + hsh * 37.0, swBy * 9.0, hsh * 19.0 ) );
		float swLam = ( swL.r - 0.5 ) + 0.55 * ( swL.g - 0.5 ) * smoothstep( 0.3, 0.7, swL.b );
	#else
		float swBlot = ( swN.b - 0.5 ) * 0.7;
		float swLam = 0.0;
	#endif
	// Wear: weather side, foot and arrises, pushed about by the blotches.
	swWear = clamp( swBlast * 0.95 + swBlot * 0.8 - 0.12 + 0.25 * step( 0.86, swH3 ), 0.0, 1.0 );
	float swEat = smoothstep( 0.42, 0.62, swWear );
	// The dressing of this stone: rubbed, broad-chiselled or claw-dressed, turned its own way.
	float swDr = swH2 < 0.42 ? 2.0 : swH2 < 0.76 ? 0.0 : 1.0;
	if ( swUp > 0.5 ) swDr = swH2 < 0.7 ? 2.0 : 1.0;
	float swTurn = ( swH3 - 0.5 ) * 1.1 + ( fract( hsh * 5.3 ) > 0.5 ? 1.57 : 0.0 );
	vec2 swOff = vec2( hsh * 7.31, swH2 * 5.0 );
	vec4 swS;
	#if SW_TIER >= 2
		swS = swMasonTurned( bu + swOff, swDr, 1.0, swTurn );
		vec4 swE = swMason( bu + swOff.yx, 3.0, 1.0 );
		swS.xy *= 0.62;
		swE.xy *= 0.8;
		swS = mix( swS, swE, swEat );
	#else
		if ( swEat > 0.5 ) swS = swMason( bu + swOff.yx, 3.0, 1.0 );
		else swS = swMasonTurned( bu + swOff, swDr, 1.0, swTurn );
		swS.xy *= 0.68;
	#endif
	float swRub = swDr == 2.0 ? 1.0 - swEat : 0.0;
	swSlope = swS.xy;
	#if SW_TIER >= 2
		vec4 swF = swTex( vWPos * 23.0 + 1.7 );
	#else
		vec4 swF = vec4( swS.z, swS.w, swS.z, 0.5 );
	#endif
	// Broken arrises: along every edge the stone has crumbled back a little, here a few
	// millimetres, there a hand's breadth, most on the weather side.
	float swChip = 0.0;
	float swEdge = 0.0;
	if ( swBlock ) {
		vec2 eb = min( bu, bs - bu );
		float ed = min( eb.x, eb.y );
		float en = swF.r * 0.2 + swN.a * 0.5 + swBlot * 0.7 + 0.16 * swBlast;
		float cw = 0.002 + 0.075 * smoothstep( 0.46, 0.95, en );
		swChip = 1.0 - smoothstep( cw * 0.7, cw, ed + ( swF.b - 0.5 ) * 0.02 + ( swS.z - 0.5 ) * 0.03 );
		swEdge = 1.0 - smoothstep( 0.0, 0.05 + 0.09 * swN.a, ed );
		vec2 out2 = eb.x < eb.y ? vec2( bu.x < bs.x * 0.5 ? 1.0 : -1.0, 0.0 ) : vec2( 0.0, bu.y < bs.y * 0.5 ? 1.0 : -1.0 );
		swSlope += out2 * swChip * ( 0.3 + 0.5 * swF.g ) + ( swF.ra - 0.5 ) * swChip * 0.5;
	}
	float swTone = clamp( vExtra.x, 0.0, 3.0 );
	vec3 alb;
	#ifdef SW_SHAFT
		alb = mix( uFresh, uBlast, swBlast * 0.85 ) * uTint;
	#else
		alb = uSite * mix( 1.0, 1.12, swBlast );
	#endif
	if ( swTone > 1.9 ) {
		// A repair in small brickwork: courses of 8 cm, half-bond, soft mortar.
		vec2 bq = vec2( bu.x / 0.235, bu.y / 0.082 );
		float row = floor( bq.y );
		bq.x += mod( row, 2.0 ) * 0.5 + 0.13 * sin( row * 7.3 );
		vec2 bf = fract( bq );
		vec2 be = min( bf, 1.0 - bf ) * vec2( 0.235, 0.082 );
		float bj = smoothstep( 0.004, 0.012 + 0.004 * swN.a, min( be.x, be.y ) );
		float bh = fract( sin( dot( floor( bq ), vec2( 12.99, 78.23 ) ) ) * 43758.5 );
		alb = mix( alb * vec3( 0.86, 0.82, 0.76 ), alb * mix( vec3( 1.2, 0.84, 0.66 ), vec3( 1.0, 0.8, 0.68 ), bh ) * ( 0.78 + 0.45 * bh ), bj );
		vec2 bd = step( bf, vec2( 0.5 ) ) * 2.0 - 1.0;
		swSlope = swSlope * 0.7 + ( be.x < be.y ? vec2( bd.x, 0.0 ) : vec2( 0.0, bd.y ) ) * ( 1.0 - smoothstep( 0.006, 0.016, min( be.x, be.y ) ) ) * -0.7 * step( 0.004, min( be.x, be.y ) );
		swTone = 0.5;
	} else if ( swTone > 1.05 ) {
		// A new stone let in, or the threshold: paler, less weathered.
		alb *= 1.16;
		swTone = 0.6;
	}
	// Each stone from its own bed: value and a slight hue drift.
	alb *= ( 0.76 + 0.48 * swTone ) * mix( vec3( 1.05, 0.995, 0.93 ), vec3( 0.94, 1.0, 1.08 ), fract( hsh * 7.3 ) );
	alb *= 0.86 + 0.28 * swN.r;
	alb *= 1.0 + 0.34 * swBlot;
	#if SW_TIER >= 2
		// Bedding: iron-dark and pale laminae, standing out where the wind has worked.
		float swBedK = 0.35 + 0.65 * step( 0.55, swH3 );
		alb *= 1.0 + swLam * swBedK * ( 0.14 + 0.16 * swEat );
		alb = mix( alb, alb * vec3( 1.06, 0.97, 0.88 ), clamp( swLam * swBedK, 0.0, 0.6 ) );
		swSlope.y += ( swL.a - 0.5 ) * swBedK * ( 0.06 + 0.3 * swEat );
	#endif
	alb *= 0.8 + 0.4 * swS.z;
	alb *= mix( 0.62, 1.0, swS.w );
	swCav = swS.w;
	// Grime in the margins of the joints, a lighter break where the edge has gone.
	alb *= 1.0 - 0.2 * swEdge * ( 1.0 - swChip );
	alb = mix( alb, alb * vec3( 1.12, 1.08, 1.03 ) * ( 0.74 + 0.5 * swF.g ), swChip * 0.75 );
	#if SW_TIER >= 1
	{
		// One stone in eight has split: a hairline that wanders with the blotches.
		float cx = bu.x - bs.x * ( 0.25 + 0.5 * fract( hsh * 17.3 ) ) - ( bu.y - bs.y * 0.5 ) * ( fract( hsh * 29.1 ) - 0.5 ) * 0.9 - swBlot * 0.2 - ( swF.g - 0.5 ) * 0.035;
		float cp = max( fwidth( bu.x ) + fwidth( bu.y ), 1e-4 );
		float ck = ( 1.0 - smoothstep( 0.0025, 0.0025 + cp, abs( cx ) ) ) * min( 1.0, 0.006 / cp ) * ( swBlock && fract( hsh * 41.7 ) < 0.13 ? 1.0 : 0.0 );
		alb *= 1.0 - 0.72 * ck;
		swCav *= 1.0 - 0.6 * ck;
	}
	#endif
	#if SW_TIER >= 1
	{
		// Run-off streaks stretched down the face (one fetch): varnish under the string courses
		// and on lee faces, verdigris under the bronze.
		// (Read in world space: a tangent from the normal turns every bump into contour lines.)
		vec4 sk = swTex( vWPos * vec3( 3.1, 0.13, 3.1 ) + vec3( 0.4 * swN.b, 0.5, 0.0 ) );
		#if SW_TIER >= 2
			// Each wash is a bundle of narrow trickles, not one soft bar.
			vec4 sk2 = swTex( vWPos * vec3( 12.7, 0.31, 12.7 ) + vec3( 0.5 * swM.r, 0.2, 0.0 ) );
			sk = clamp( ( sk - 0.5 ) * 0.8 + ( sk2 - 0.5 ) * 0.95 + 0.5, 0.0, 1.0 );
			// The stone drinks some of it: every run fades and starts again on its way down.
			float skB = 0.2 + 0.8 * smoothstep( 0.3, 0.72, swM.g * 0.6 + swN.g * 0.4 );
		#else
			float skB = 0.8;
		#endif
		#ifdef SW_SHAFT
			float lee = 1.0 - smoothstep( -0.5, 0.1, dot( normalize( vWN.xz + vec2( 1e-5 ) ), -uWind ) );
			float ledge = max( vBlk.w, 0.0 );
			float drip = exp( - ledge / ( 0.6 + 2.6 * sk.a ) );
			float varn = skB * smoothstep( 0.42, 0.74, sk.b ) * max( drip, 0.34 * lee ) * ( 1.0 - 0.85 * swBlast ) * uVarnishK * ( 1.0 - swMortar );
			alb = mix( alb, uVarnishCol * ( 0.85 + 0.3 * sk.a ), clamp( varn, 0.0, 1.0 ) * 0.78 * ( 1.0 - 0.6 * swChip ) );
			float st = 0.0;
			for ( int i = 0; i < 3; i++ ) {
				float d = uRace[ i ] - vFace.y;
				st = max( st, step( 0.0, d ) * ( 1.0 - smoothstep( 0.3, 4.5, d ) ) );
			}
			alb = mix( alb, uVerd, st * smoothstep( 0.5, 0.78, sk.g ) * 0.5 );
		#else
			alb *= 1.0 - 0.24 * skB * smoothstep( 0.46, 0.74, sk.b ) * ( 1.0 - swBlast ) * ( 1.0 - swUp );
		#endif
	}
	#endif
	// Sand: the terrain's albedo scale (its Oren-Nayar darkening folded in), grain speckle.
	vec3 sandA = uSand * ( 0.6 + 0.11 * swN.r ) * ( 0.9 + 0.2 * swS.z ) * mix( 0.72, 1.0, swUp );
	// Grains caught on stone are the pale dust of the sand, not its full colour.
	sandA = mix( vec3( dot( sandA, vec3( 0.2126, 0.7152, 0.0722 ) ) ), sandA, mix( 0.6, 0.88, swUp ) ) * mix( 0.95, 1.08, swUp );
	float up = swGN.y + 0.3 * ( swN.a - 0.5 );
	#ifdef SW_SHAFT
		swDust = smoothstep( 0.78, 0.95, up ) * 0.85;
		// Joints: packed mortar, and blown sand in the lowest ones.
		alb = mix( alb, mix( alb * 0.72, sandA * 0.62, smoothstep( 3.2, 0.6, vFace.y + 2.0 * ( swN.g - 0.5 ) ) ), swMortar );
	#else
		// Dust lies in the hollows and joints of up-facing stone; the stone stays darker than sand.
		swDust = smoothstep( 0.7, 0.95, up ) * ( 0.06 + 0.26 * smoothstep( 0.45, 0.8, swN.g ) + 0.4 * ( 1.0 - swS.w ) );
		// Under the sand: a ragged line that follows the relief of the stone, a thin band of
		// grains above it, a damp-dark contact at it.
		float hs = vBlk.w - 0.014 * swUp + ( swS.z - 0.5 ) * 0.03 - ( 1.0 - swS.w ) * 0.012 + ( swN.b - 0.5 ) * 0.03;
		#if SW_TIER >= 2
			hs += ( swM.b - 0.5 ) * 0.045 + ( swF.b - 0.5 ) * 0.03;
		#endif
		float buried = 1.0 - smoothstep( mix( 0.0, -0.012, swUp ), mix( 0.05, 0.014, swUp ), hs );
		// Well under the line an upright face is stone again: where the scour has opened it, it
		// is a footing and not a wedge of sand.
		buried *= mix( smoothstep( -0.1, -0.03, hs ), 1.0, swUp );
		alb *= 1.0 - 0.3 * ( 1.0 - smoothstep( 0.02, 0.3, hs ) ) * ( 1.0 - swUp );
		swDust = max( swDust, buried );
	#endif
	alb = mix( alb, sandA, swDust );
	// Salt crust low on the stone.
	alb = mix( alb, vec3( 0.86, 0.84, 0.8 ), uSalt * ( 1.0 - smoothstep( 0.6, 3.0, vFace.y + swN.b * 1.5 ) ) * smoothstep( 0.35, 0.6, swN.a ) * 0.7 );
	// At the edge of a sliver a multisampled pixel reads its attributes from outside the
	// triangle: without limits single pixels burn white or red all over a distant shaft.
	alb = clamp( alb, 0.0, 1.0 );
	swSlope = clamp( swSlope, -1.5, 1.5 );
	diffuseColor.rgb = alb;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = clamp( mix( 0.88, 0.7, swBlast ) + 0.08 * swWear + 0.1 * swDust - 0.12 * swRub, 0.5, 0.97 );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	normal = swSlopeNormal( normal, - vViewPosition, swUV, swSlope * ( 1.0 - 0.75 * swDust ) );`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		float ex = 1.0 / max( uExposure, 0.05 );
		vec3 e = vec3( 0.0 );
		#ifdef SW_SHAFT
			float f0 = vFace.x;
			float lit = step( vFace.y, uFillY );
			// Slot walls (2 = lip, 3 = glass): bright at the glass, dark at the lip.
			float wall = ( f0 > 1.9 && f0 < 3.2 ) ? clamp( f0 - 2.0, 0.0, 1.0 ) : 0.0;
			e += alb * uLitCol * uSeamV * lit * 0.5 * wall * wall;
			// The face beside the slot.
			float beside = f0 <= 0.0 ? exp( f0 / 0.35 ) : 0.0;
			e += alb * uLitCol * uSeamV * lit * 0.06 * beside;
			// Soffits and down-facing surfaces near a lit seam: light from below.
			float soffit = ( 1.0 - smoothstep( -0.85, -0.3, vWN.y ) ) * exp( min( f0, 0.0 ) / 0.8 );
			e += alb * uLitCol * uSeamV * uLit * 0.25 * soffit;
			// The lit court throws light back up onto the foot.
			e += alb * uLitCol * uBounce * exp( - vFace.y / 6.0 ) * ( 1.0 - smoothstep( 8.0, 10.0, vFace.y ) );
		#else
			// The paving next to the steps never goes black when lit.
			e += alb * uLitCol * uCourtGlow * 0.02 * smoothstep( 0.4, 0.9, vWN.y ) * exp( - length( vObj.xz ) / 9.0 );
		#endif
		totalEmissiveRadiance += e * ex;
	}`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
	// Sand bounce: the lit erg throws warm light back up onto every face, strongest on faces
	// turned down and out (indirect, never emissive: spec T2). uBounceCol follows the sun.
	// With a low sun the table's flat-ground bounce collapses, but the dune faces turned to the
	// sun are lit almost square-on and face the shaded side of the shaft: lift the bounce there
	// (daylight only, so nothing glows after sunset).
	float swLowSun = ( 1.0 - smoothstep( 0.1, 0.5, uSunDir.y ) ) * smoothstep( 0.0, 0.08, uSunDir.y );
	float swAway = 0.5 - 0.5 * dot( normalize( vWN.xz + vec2( 1e-4 ) ), normalize( uSunDir.xz + vec2( 1e-4 ) ) );
	float swBK = uBounceK * ( 1.0 + 5.5 * swLowSun * ( 0.35 + 0.65 * swAway ) * ( 1.0 - abs( vWN.y ) ) );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uBounceCol * swBK * ( 0.6 - 0.4 * vWN.y );
	float swAO = clamp( vExtra.y, 0.0, 1.0 );
	reflectedLight.indirectDiffuse *= swAO;
	reflectedLight.indirectSpecular *= swAO;
	reflectedLight.directDiffuse *= mix( 1.0, swAO, 0.5 ) * mix( 0.5, 1.0, swCav );`,
      );
  };
  m.customProgramCacheKey = () => `sandwake-beacon-stone-7-${shaft ? 'shaft' : 'site'}-${pointLit ? 1 : 0}-${o.tier()}`;
  return /** @type {THREE.MeshStandardMaterial & { userData: { uniforms: any } }} */ (m);
}

/**
 * Seam glass, niche grilles, wake plates and lantern throat.
 * @param {{ time: {value: number}, atmo: ReturnType<typeof atmoRefs>, tier: () => number }} o
 */
export function createGlassMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2, metalness: 0 });
  const uniforms = {
    uTime: o.time,
    uExposure: o.atmo.uExposure,
    uLitCol: { value: lin('#9CFFE6') },
    uEdgeCol: { value: lin('#3FE0C0') },
    uGlass: { value: lin('#0B1A18') },
    uNoise3: { value: getBeaconNoise() },
    uPlateCol: { value: lin('#8E7A45') },
    uFillY: { value: -1 },
    uSeamV: { value: 0 },
    uHum: { value: 0 },
    uLit: { value: 0 },
    uPlate: { value: new THREE.Vector3() },
    uThroat: { value: 0 },
    uNicheV: { value: 0 },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${FRAG_PARS}
uniform float uTime;
uniform float uExposure;
uniform vec3 uLitCol;
uniform vec3 uEdgeCol;
uniform vec3 uGlass;
uniform vec3 uPlateCol;
uniform float uFillY;
uniform float uSeamV;
uniform float uHum;
uniform float uLit;
uniform vec3 uPlate;
uniform float uThroat;
uniform float uNicheV;
float swKind;
float swPlateH;
${NOISE_GLSL}
// The three-sided line of the plate, the plan of the spire itself: 0 in the middle, 1 at the frame.
float swTri( vec2 p ) {
	p.y += 0.1;
	vec3 e = vec3( p.x * 0.866 + p.y * 0.5, - p.x * 0.866 + p.y * 0.5, - p.y );
	e = max( e + 0.12, 0.0 );
	return length( e ) - 0.12;
}
float swInlay( vec2 p ) {
	return 1.0 - smoothstep( 0.022, 0.034, abs( swTri( p ) - 0.42 ) );
}
float swPiece( float fillY, float y0, float y1 ) {
	if ( fillY <= y0 ) return 0.0;
	if ( fillY < y1 ) return 2.0;
	return 0.25 + 0.75 * smoothstep( 0.0, 3.6, fillY - y1 );
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	swKind = floor( vBlk.w + 0.5 );
	swPlateH = 0.0;
	diffuseColor.rgb = uGlass;
	if ( swKind == 2.0 ) {
		// Wake plate: cast bronze, rubbed bright on its raised rim, dark in the recesses, with a
		// three-sided line of inlaid glass (the only part that lights).
		vec2 pq = vBlk.xy;
		vec4 n1 = swTex( vec3( pq * 3.1, vWPos.x + vWPos.z ) );
		vec4 n2 = swTex( vec3( pq * 13.0, 3.0 ) );
		float sq = max( abs( pq.x ), abs( pq.y ) );
		float rim = smoothstep( 0.8, 0.86, sq + 0.03 * ( n1.r - 0.5 ) );
		float tri = swTri( pq );
		// Low in the panel, a hollow the size of a palm, worn bright by every hand before this one.
		float hand = 1.0 - smoothstep( 0.05, 0.34, length( ( pq - vec2( 0.03, -0.07 ) ) * vec2( 1.0, 0.84 ) ) + 0.12 * ( n1.g - 0.5 ) );
		vec3 oxide = vec3( 0.15, 0.1, 0.058 ) * ( 0.7 + 0.6 * n1.b );
		vec3 bare = vec3( 0.5, 0.35, 0.17 );
		float rub = clamp( rim * ( 0.25 + 0.55 * n2.r ) + hand * 0.95 + 0.22 * smoothstep( 0.6, 0.8, n2.g ), 0.0, 1.0 );
		diffuseColor.rgb = mix( oxide, bare, rub );
		// Verdigris sits where nothing rubs: against the frame and in the groove of the inlay.
		float quiet = max( smoothstep( 0.52, 0.8, sq ) * ( 1.0 - rim ), 1.0 - smoothstep( 0.02, 0.12, abs( tri - 0.52 ) ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.19, 0.29, 0.23 ), quiet * smoothstep( 0.35, 0.62, n1.a * 0.6 + n2.b * 0.4 ) * 0.8 );
		diffuseColor.rgb *= 1.0 - 0.5 * smoothstep( 0.72, 0.8, sq ) * ( 1.0 - rim );
		diffuseColor.rgb = mix( diffuseColor.rgb, uGlass, swInlay( pq ) );
		swPlateH = 0.012 * rim - 0.016 * hand - 0.008 * swInlay( pq ) + 0.0025 * n1.r + 0.0012 * n2.r;
	}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = swKind == 2.0 ? 0.5 : 0.18 + 0.1 * vBlk.z;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	if ( swKind == 2.0 ) normal = swBump( - vViewPosition, normal, swPlateH );`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
	metalnessFactor = swKind == 2.0 ? 0.35 : 0.0;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		float ex = 1.0 / max( uExposure, 0.05 );
		float breath = 0.75 + 0.25 * sin( uTime * 1.2566 );
		float y0 = vBlk.x;
		float y1 = vBlk.y;
		float v = 0.0;
		// Core-to-edge colour across the piece (the inlay is thicker in the middle).
		float across = 1.0;
		if ( swKind == 0.0 ) {
			v = uSeamV * swPiece( uFillY, y0, y1 ) * ( 0.9 + 0.2 * vBlk.z );
			// Dormant breath in the lowest 3 m of each seam.
			v += uHum * breath * ( 1.0 - smoothstep( 3.0, 5.2, y0 ) );
			float ends = smoothstep( 0.0, 0.08, vFace.y - y0 ) * smoothstep( 0.0, 0.08, y1 - vFace.y );
			// Thicker inlay in the middle of the slot, a slow gradient along each piece.
			float xa = vExtra.z;
			across = 1.0 - 0.5 * xa * xa;
			v *= ( 0.55 + 0.45 * ends ) * across * ( 0.85 + 0.15 * smoothstep( y0, y1, vFace.y ) );
		} else if ( swKind == 1.0 ) {
			v = uHum * breath * 1.2 + uNicheV;
			v *= 0.55 + 0.45 * smoothstep( 0.0, 1.6, vFace.y + 0.2 );
		} else if ( swKind == 2.0 ) {
			int f = int( floor( vExtra.x * 2.0 + 0.5 ) );
			v = f == 0 ? uPlate.x : f == 1 ? uPlate.y : uPlate.z;
			v *= 0.9 * swInlay( vBlk.xy );
		} else {
			v = uThroat * ( 0.8 + 0.2 * smoothstep( y0, y1, vFace.y ) );
		}
		// Teal body; only the head piece (above the clip) is let go to near-white.
		vec3 col = mix( uEdgeCol, uLitCol, clamp( v / 3.0, 0.0, mix( 0.55, 0.9, smoothstep( 1.8, 2.6, v ) ) ) );
		// A faint dormant breath is greyed, not a saturated green panel.
		col = mix( vec3( dot( col, vec3( 0.3, 0.59, 0.11 ) ) ), col, 0.35 + 0.65 * smoothstep( 0.05, 0.6, v ) );
		totalEmissiveRadiance += col * v * ex;
	}`,
      );
  };
  m.customProgramCacheKey = () => 'sandwake-beacon-glass-4';
  return /** @type {THREE.MeshStandardMaterial & { userData: { uniforms: any } }} */ (m);
}
