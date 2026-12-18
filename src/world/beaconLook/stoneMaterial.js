/**
 * Beacon stone and seam-glass materials (spec beacon-realism B1, B5, B7, B8).
 *
 * Stone: the imported shaft stone (dark, sand-blasted pale on the windward foot and on the
 * arrises, desert varnish run-off under the string courses, verdigris stain under the bronze)
 * or the site stone of the steps, kerb and paving, plus the sand-bed branch for the court bed
 * and drifts. Dressed surface: a pecked field inside a smooth drafted margin per block, from
 * the block-local UV (analytic margin, one noise fetch for the pecking). No self-lighting
 * except where a lit seam actually throws light: the slot walls, the stone beside the slot,
 * the soffits above it and the bounce from the lit court on the lower shaft. Every emissive
 * is a display value divided by the exposure (bloom threshold 1.5 on that scale).
 *
 * Glass: the seam pieces, the niche grilles, the wake plates and the lantern throat. Pieces
 * light one by one as the fill passes them (staging.js `pieceBrightness`).
 *
 * Tiers (`ctx.quality.name`): Low 2 fetches per stone pixel (tone, pecking), Medium 3
 * (+ streaks for varnish and stain), High / Ultra 3 plus fine grain from the same fetch.
 * @module world/beaconLook/stoneMaterial
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';
import { getDressedStone, STONE_TILE_M } from './stoneTex.js';

/** Renderer for the anisotropy limit of the dressed-stone map (set by beacons.js). */
let stoneRenderer = null;
export function setStoneRenderer(r) {
  stoneRenderer = r;
}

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
    uFresh: { value: lin('#5C5148') },
    uBlast: { value: lin('#94866F') },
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
    uStoneTex: { value: getDressedStone(stoneRenderer) },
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
uniform sampler2D uStoneTex;
uniform vec3 uBounceCol;
uniform float uBounceK;
uniform vec3 uSunDir;
uniform float uLodFade;
float swBlast;
float swDust;
float swGrit;
float swMargin;
float swPeck;
float swCrack;
float swFade;
float swThin;
float swLine;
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
	// Tooling UV in metres: block-local on dressed blocks (offset and quarter-turned per block
	// so no two blocks match), the ground plan on paving.
	swUV = swBlock ? ( fract( hsh * 5.3 ) > 0.5 ? bu.yx : bu ) : vWPos.xz * ( vFace.z < -0.5 ? 3.0 : 1.0 );
	vec4 swS = texture( uStoneTex, ( swUV + vec2( hsh * 7.31, fract( hsh * 3.7 ) * 5.0 ) ) * ${(1 / STONE_TILE_M).toFixed(4)} );
	// Point-chisel pits: struck round dents along diagonal passes (stoneTex.js).
	swPeck = 1.0 - swS.a;
	swSlope = ( swS.rg - 0.5 ) * 2.0 * 0.85;
	swFade = 1.0 - smoothstep( 0.01, 0.05, max( fwidth( bu.x ), fwidth( bu.y ) ) );
	// Drafted margin: a smooth band 6 cm wide round each block face, the pecked field 3 mm
	// proud of it with a tooled line at its edge.
	swMargin = 0.0;
	swLine = 0.0;
	if ( swBlock ) {
		float dl = bu.x, dr = bs.x - bu.x, db = bu.y, dt = bs.y - bu.y;
		float mm = min( min( dl, dr ), min( db, dt ) );
		vec2 gIn = mm == dl ? vec2( 1.0, 0.0 ) : mm == dr ? vec2( -1.0, 0.0 ) : mm == db ? vec2( 0.0, 1.0 ) : vec2( 0.0, -1.0 );
		if ( fract( hsh * 5.3 ) > 0.5 ) gIn = gIn.yx;
		float tm = clamp( ( mm - 0.05 ) / 0.022, 0.0, 1.0 );
		swMargin = 1.0 - tm * tm * ( 3.0 - 2.0 * tm );
		// Field step: 3 mm over the 2.2 cm rise (analytic slope), and the tooled line.
		float dS = 6.0 * tm * ( 1.0 - tm ) / 0.022;
		float line = exp( - pow( ( mm - 0.074 ) / 0.0025, 2.0 ) );
		swSlope = swSlope * ( 1.0 - swMargin ) + 0.12 * swSlope * swMargin + gIn * ( 0.003 * dS - 0.45 * line * sign( mm - 0.074 ) ) * swFade;
		swLine = line;
	}
	// Hairlines: straight, from a block edge, one block in five.
	swCrack = 0.0;
	if ( hsh > 0.8 && bs.x > 0.05 ) {
		float a = hsh * 47.0;
		vec2 dir = vec2( cos( a ), sin( a ) );
		vec2 p0 = vec2( fract( hsh * 13.7 ) * bs.x, 0.0 );
		vec2 q = bu - p0;
		float along = dot( q, dir );
		float off = dot( q, vec2( -dir.y, dir.x ) ) + 0.012 * sin( along * 9.0 + hsh * 20.0 );
		swCrack = ( 1.0 - smoothstep( 0.0, 0.004 + 0.5 * fwidth( off ), abs( off ) ) ) * step( 0.0, along ) * ( 1.0 - smoothstep( 0.4, 0.9, along / max( bs.y, 0.5 ) ) );
	}
	vec3 alb;
	#ifdef SW_SHAFT
		vec2 nh = normalize( vWN.xz + vec2( 1e-5 ) );
		float windward = dot( nh, -uWind ) * ( 1.0 - abs( vWN.y ) );
		swBlast = ( 1.0 - smoothstep( 4.0, 10.0, vFace.y + ( swN.r - 0.5 ) * 3.0 ) ) * smoothstep( -0.2, 0.5, windward );
		swBlast = clamp( max( swBlast, vFace.z * 0.75 ) + ( swN.g - 0.5 ) * 0.25, 0.0, 1.0 );
		alb = mix( uFresh, uBlast, swBlast ) * uTint;
	#else
		swBlast = clamp( vFace.z * 0.6, 0.0, 1.0 );
		// Site stone always sits darker than the sunlit sand round it.
		alb = uSite * 0.68 * mix( 1.0, 1.1, swBlast );
	#endif
	// Per-block tone with a slight hue drift, metre-scale mottling.
	alb *= ( 0.8 + 0.4 * vExtra.x ) * mix( vec3( 1.05, 0.99, 0.93 ), vec3( 0.95, 1.0, 1.05 ), fract( hsh * 7.3 ) );
	alb *= 0.84 + 0.32 * swN.r;
	// Pit floors hold grime; the drafted margin is rubbed smoother and a little paler.
	alb *= mix( 1.0 - 0.3 * swPeck, 1.06, swMargin * ( 1.0 - swBlast ) );
	alb *= 1.0 - 0.3 * swLine * swFade;
	alb *= 1.0 - 0.45 * swCrack;
	#if SW_TIER >= 1
	{
		// Run-off streaks stretched 12:1 down the face (one fetch): varnish under the string
		// courses and on lee faces, verdigris under the bronze.
		vec4 sk = swTex( vec3( ( bu.x + hsh * 11.0 ) * 1.9, vFace.y * 0.16, hsh * 5.0 + 0.5 ) );
		#ifdef SW_SHAFT
			float lee = 1.0 - smoothstep( -0.5, 0.1, dot( normalize( vWN.xz + vec2( 1e-5 ) ), -uWind ) );
			float drip = exp( - vBlk.w / 2.0 );
			float varn = smoothstep( 0.42, 0.72, sk.b ) * max( drip, 0.55 * lee ) * ( 1.0 - swBlast ) * uVarnishK;
			alb = mix( alb, uVarnishCol * ( 0.85 + 0.3 * sk.a ), clamp( varn, 0.0, 1.0 ) * 0.85 );
			float st = 0.0;
			for ( int i = 0; i < 3; i++ ) {
				float d = uRace[ i ] - vFace.y;
				st = max( st, step( 0.0, d ) * ( 1.0 - smoothstep( 0.3, 3.5, d ) ) );
			}
			alb = mix( alb, uVerd, st * smoothstep( 0.55, 0.8, sk.g ) * 0.4 );
		#else
			alb *= 1.0 - 0.18 * smoothstep( 0.5, 0.8, sk.b ) * ( 1.0 - swBlast );
		#endif
	}
	#endif
	// Dust on every ledge and up-facing surface; the sand bed and drifts.
	float up = vWN.y + 0.3 * ( swN.a - 0.5 );
	#ifdef SW_SHAFT
		swDust = smoothstep( 0.78, 0.95, up ) * 0.9;
	#else
		// Walked paving and kerb tops hold dust in patches, not a full coat: the slabs stay
		// clearly darker than the sand round them.
		swDust = smoothstep( 0.78, 0.95, up ) * ( 0.25 + 0.5 * smoothstep( 0.35, 0.75, swN.g ) );
	#endif
	swGrit = step( vFace.z, -0.5 );
	swThin = 0.0;
	if ( swGrit > 0.5 ) {
		// Sand edges: the coverage is a smooth value (per vertex on a fine grid, or the mound
		// apron's lobe), pushed about by two octaves of world noise per fragment, so the rim is
		// one continuous ragged line with no islands. Near the rim the sand thins and the rock
		// shows through (albedo toward the rock, not a hard cut).
		float cov = vBlk.w > 1.5 ? vBlk.w - 2.0 : vBlk.w;
		if ( cov < 0.999 ) {
			float n2 = swTex( vec3( vWPos.x * 0.19, 0.37, vWPos.z * 0.19 ) ).r * 0.65 + swTex( vec3( vWPos.x * 0.71, 0.11, vWPos.z * 0.71 ) ).g * 0.35;
			float c = cov + ( n2 - 0.5 ) * ( vBlk.w > 1.5 ? 0.55 : 0.3 );
			if ( c < 0.12 ) discard;
			swThin = 1.0 - smoothstep( 0.12, 0.6, c );
		}
		swSlope = vec2( 0.0 );
		swUV = vWPos.xz;
	}
	{
		// Sand: the terrain's albedo scale (its Oren-Nayar darkening folded in), grain speckle and
		// a cooler, coarser tone where it thins over the rock.
		float grn = swS.b;
		vec3 sandA = uSand * ( 0.6 + 0.11 * swN.r ) * ( 0.9 + 0.18 * grn );
		sandA = mix( sandA, sandA * vec3( 0.8, 0.66, 0.56 ), swThin * 0.75 );
		alb = mix( alb, sandA, max( swDust, swGrit ) );
	}
	// Salt crust low on the stone.
	alb = mix( alb, vec3( 0.86, 0.84, 0.8 ), uSalt * ( 1.0 - smoothstep( 0.6, 3.0, vFace.y + swN.b * 1.5 ) ) * smoothstep( 0.35, 0.6, swN.a ) * 0.8 );
	diffuseColor.rgb = alb;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = clamp( mix( 0.88, 0.6, swBlast ) - 0.12 * swMargin + 0.1 * swDust + 0.06 * swPeck + 0.1 * swGrit, 0.5, 0.97 );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	{
		// Normal from the stored slope of the dressed-stone map (and the analytic margin step),
		// in the block's own tangent frame; the blast wears the tooling down.
		vec2 g = swSlope * ( 1.0 - 0.6 * swBlast );
		if ( swGrit > 0.5 ) {
			// Wind ripples on the sand: asymmetric, two scales, flattened on the drift flanks.
			vec2 rd = vec2( 0.5, -0.866 );
			float p1 = dot( vWPos.xz, rd ) * 19.6 + swN.r * 6.0;
			float p2 = dot( vWPos.xz, vec2( 0.42, -0.9 ) ) * 69.8 + swN.g * 9.0;
			float f1 = 1.0 - smoothstep( 0.3, 1.1, fwidth( p1 ) );
			float f2 = 1.0 - smoothstep( 0.3, 1.1, fwidth( p2 ) );
			float flat0 = smoothstep( 0.8, 0.97, vWN.y ) * ( 1.0 - swThin );
			g = rd * ( 0.13 * ( cos( p1 ) + 0.45 * cos( 2.0 * p1 ) ) * f1 + 0.05 * cos( p2 ) * f2 ) * flat0 * ( 0.5 + 0.8 * swN.b );
		}
		vec3 q0 = dFdx( - vViewPosition );
		vec3 q1 = dFdy( - vViewPosition );
		vec2 st0 = dFdx( swUV );
		vec2 st1 = dFdy( swUV );
		vec3 N0 = normal;
		vec3 q1p = cross( q1, N0 );
		vec3 q0p = cross( N0, q0 );
		vec3 T = q1p * st0.x + q0p * st1.x;
		vec3 B = q1p * st0.y + q0p * st1.y;
		float det = max( dot( T, T ), dot( B, B ) );
		float sc = det == 0.0 ? 0.0 : inversesqrt( det );
		normal = normalize( N0 - ( T * g.x + B * g.y ) * sc );
	}`,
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
			e += alb * uLitCol * uSeamV * lit * 0.06 * beside * ( 1.0 - swGrit );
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
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uBounceCol * swBK * ( 0.6 - 0.4 * vWN.y ) * ( 1.0 - swGrit * 0.6 );
	reflectedLight.indirectDiffuse *= vExtra.y;
	reflectedLight.indirectSpecular *= vExtra.y;
	reflectedLight.directDiffuse *= mix( 1.0, vExtra.y, 0.5 );`,
      );
  };
  m.customProgramCacheKey = () => `sandwake-beacon-stone-${shaft ? 'shaft' : 'site'}-${pointLit ? 1 : 0}-${o.tier()}`;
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
	diffuseColor.rgb = uGlass;
	if ( swKind == 2.0 ) {
		// Wake plate: cast bronze, rubbed bright round its rim and on the raised rings, dark in
		// the recesses, with an inlaid glass ring (the only part that lights).
		vec2 pq = vBlk.xy;
		float r = length( pq );
		float rim = smoothstep( 0.78, 0.95, max( abs( pq.x ), abs( pq.y ) ) );
		float rings = 0.5 + 0.5 * cos( r * 40.0 );
		float boss = 1.0 - smoothstep( 0.18, 0.24, r );
		vec3 oxide = vec3( 0.075, 0.05, 0.028 );
		vec3 bare = vec3( 0.36, 0.25, 0.11 );
		diffuseColor.rgb = mix( oxide * ( 0.8 + 0.4 * rings ), bare, clamp( rim * 0.85 + boss * 0.6, 0.0, 1.0 ) );
		float inlay = smoothstep( 0.5, 0.53, r ) * ( 1.0 - smoothstep( 0.66, 0.69, r ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, uGlass, inlay );
	}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = swKind == 2.0 ? 0.42 : 0.18 + 0.1 * vBlk.z;`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
	metalnessFactor = swKind == 2.0 ? 0.8 : 0.0;`,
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
			float r = length( vBlk.xy );
			v *= 0.9 * smoothstep( 0.5, 0.53, r ) * ( 1.0 - smoothstep( 0.66, 0.69, r ) );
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
  m.customProgramCacheKey = () => 'sandwake-beacon-glass-2';
  return /** @type {THREE.MeshStandardMaterial & { userData: { uniforms: any } }} */ (m);
}
