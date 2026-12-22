/**
 * One material for everything people built (v2-structures plan 4.3): mud brick under eroding
 * plaster, rubble, dressed stone, timber, cloth and clay, from the shared masonry array.
 *
 * Plaster stays where `keep` (baked wear, pushed about by two noises) is positive and shows
 * the brick or rubble under it elsewhere, with a broken lip at the edge. Weathering follows
 * its cause: runs under ledges, a salt band over the sand, dust on upward faces, and the sand
 * itself along a ragged line at the foot (from the height over the drift grid).
 *
 * Tiers: Low 2 fetches a pixel, Medium 4, High and Ultra 9.
 * @module world/structures/material
 */
import * as THREE from 'three';
import { masonUniform } from './masonTex.js';
import { MASON_GLSL } from './masonGlsl.js';
import { NOISE_GLSL, getBeaconNoise } from '../beaconLook/stoneMaterial.js';
import { OVER_MAX, LEDGE_MAX, GLOW, DARK } from './kit.js';

const VERT_PARS = /* glsl */ `
attribute vec4 aW;
attribute vec4 aS;
varying vec4 vW;
varying vec4 vS;
varying vec2 vMuv;
varying vec3 vWPos;
varying vec3 vWN;
`;

const VERT_MAIN = /* glsl */ `
vW = aW;
vS = aS;
vMuv = uv;
#ifdef USE_INSTANCING
	vWN = normalize( mat3( modelMatrix ) * mat3( instanceMatrix ) * objectNormal );
	vWPos = ( modelMatrix * instanceMatrix * vec4( position, 1.0 ) ).xyz;
#else
	vWN = normalize( mat3( modelMatrix ) * objectNormal );
	vWPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
#endif
#ifdef SW_LOOSE
	// Loose stones: hash and height over the sand come with the instance.
	vS.y = aLoose.x;
	vW.y = ( ( vWPos.y - aLoose.y ) + 1.0 ) / ${(OVER_MAX + 1).toFixed(1)};
	vMuv = uv + aLoose.x * vec2( 7.3, 3.1 );
#endif
#ifdef SW_RUIN
	// Column drums and blocks (dressing.js InstancePool): ground height per instance.
	vS.y = 0.95 * fract( sin( dot( instanceMatrix[ 3 ].xyz, vec3( 12.99, 37.7, 78.23 ) ) ) * 43758.5 );
	vW.y = ( ( vWPos.y - aGround ) + 1.0 ) / ${(OVER_MAX + 1).toFixed(1)};
	vMuv = uv + vS.y * vec2( 7.3, 3.1 );
#endif
`;

const FRAG_PARS = /* glsl */ `
varying vec4 vW;
varying vec4 vS;
varying vec2 vMuv;
varying vec3 vWPos;
varying vec3 vWN;
uniform vec3 uSand;
uniform vec3 uMud;
uniform vec3 uBrick;
uniform vec3 uStone;
uniform vec3 uBounceCol;
uniform float uExposure;
uniform float uNight;
uniform vec2 uBand;
vec2 swSlope;
float swRough;
float swDust;
float swLip;
float swGlow;
float swCav;
float swFoot;
float swB2( vec2 a ) {
	a = floor( a );
	return fract( a.x / 2.0 + a.y * a.y * 0.75 );
}
float swBayer( vec2 p ) {
	return swB2( 0.5 * p ) * 0.25 + swB2( p ) + 0.03125;
}
`;

const COLOR = /* glsl */ `
	// Levels of detail hand over by distance, dithered over a tenth of it.
	float swDist = length( vViewPosition );
	{
		float swD = swBayer( gl_FragCoord.xy );
		if ( uBand.x > 0.0 && swD > ( swDist - uBand.x * 0.94 ) / ( uBand.x * 0.06 ) ) discard;
		if ( uBand.y > 0.0 && swD <= ( swDist - uBand.y * 0.94 ) / ( uBand.y * 0.06 ) ) discard;
	}
	float swL = floor( vW.w * 15.9375 + 0.5 );
	float over = vW.y * ${(OVER_MAX + 1).toFixed(1)} - 1.0;
	float hsh = vS.y;
	float indoors = vS.w;
	float ledge = vS.x * ${LEDGE_MAX.toFixed(1)};
	vec3 swGN = normalize( vWN );
	float swUp = smoothstep( 0.5, 0.9, swGN.y );
	vec4 swN = swTex( vWPos * vec3( 0.37, 0.29, 0.37 ) + 11.0 );
	#if SW_TIER >= 1
		vec4 swM = swTex( vWPos * 1.45 + 5.0 );
	#else
		vec4 swM = swN.gbar;
	#endif
	swSlope = vec2( 0.0 );
	swRough = 0.92;
	swLip = 0.0;
	swGlow = 0.0;
	swCav = 1.0;
	swFoot = 0.0;
	vec3 alb = vec3( 0.012 );
	if ( swL > 8.5 ) {
		// A lamp behind a window, or plain dark.
		if ( swL < 9.5 ) swGlow = 0.35 + 0.65 * smoothstep( 1.0, 0.0, abs( vMuv.x ) * 3.0 );
	} else {
		float inv = swL < 3.5 ? 1.0 : swL < 6.5 ? 0.625 : swL < 7.5 ? 1.25 : 1.6667;
		bool wall = swL > 3.5 && swL < 5.5;
		float keep = swL > 5.5 ? 1.0 : -1.0;
		if ( wall && vW.x > 0.01 ) {
			keep = vW.x * 1.7 - 0.85 + ( swN.r - 0.5 ) * 1.05 + ( swM.g - 0.5 ) * 0.5;
			#if SW_TIER >= 2
				vec4 swF = swTex( vWPos * 7.3 + 2.0 );
				keep += ( swF.r - 0.5 ) * 0.17;
			#endif
		}
		bool mud = swL > 5.5 && swL < 6.5 || wall && keep > 0.0;
		float lay = mud ? 6.0 : swL;
		vec2 muv = vMuv;
		#if SW_TIER >= 2
			// Close up: grit a finger and a grain wide, and joints that are not drawn with a pen.
			float gk = 1.0 - smoothstep( 5.0, 16.0, swDist );
			vec4 swG = swTex( vWPos * 31.0 + 4.0 );
			vec4 swH = swTex( vWPos * 97.0 + 9.0 );
			float grit = swG.g * 0.5 + swH.g * 0.5 - 0.5;
			muv += ( swG.rb - 0.5 ) * ( swL > 3.5 && swL < 4.5 && ! mud ? 0.03 : wall ? 0.01 : 0.0 ) * gk;
		#endif
		vec4 S = swMason( muv, lay, inv );
		#if SW_TIER >= 2
			// A second read at another scale breaks what is left of the repeat.
			vec4 S2 = swMason( vMuv.yx * 0.37 + 0.31, mud ? 6.0 : 2.0, 0.625 );
			S.z = clamp( S.z + ( S2.z - 0.5 ) * 0.7, 0.0, 1.0 );
			S.xy += S2.yx * 0.25;
		#endif
		if ( swL > 7.5 ) {
			// The weave is finer than a pixel a few steps away: let it go before it beats.
			float wk = 1.0 - smoothstep( 1.5, 6.0, swDist );
			S.xy *= wk;
			S.z = mix( 0.5, S.z, 0.25 + 0.75 * wk );
			S.w = mix( 0.94, S.w, wk );
		}
		#if SW_TIER >= 2
			S.z = clamp( S.z + grit * ( mud ? 0.4 : wall ? 0.8 : 0.45 ) * gk, 0.0, 1.0 );
			// The rounded edges are broken too: here they catch the light, there they are gone.
			if ( wall && ! mud ) S.xy *= 1.0 - 0.75 * smoothstep( 0.3, 0.62, swG.a * 0.6 + swM.r * 0.4 ) * gk;
		#endif
		swSlope = S.xy * ( mud ? 0.75 : swL > 3.5 && swL < 4.5 ? 0.6 : 0.85 );
		// Joint edges are steep: without a limit every upper edge is a white line at noon.
		swSlope *= min( 1.0, ( wall ? 0.26 : 0.8 ) / max( length( swSlope ), 1e-3 ) );
		#if SW_TIER >= 2
			swSlope += ( swH.ra - 0.5 ) * ( mud ? 0.16 : swL > 6.5 ? 0.05 : 0.34 ) * gk;
		#endif
		float tone = 0.68 + 0.64 * S.z;
		if ( mud ) {
			alb = uMud * tone * ( 0.9 + 0.2 * swM.r );
			// Hand-high repairs and rain-washed fields differ in value.
			alb *= 0.84 + 0.32 * smoothstep( 0.3, 0.7, swN.b );
		} else if ( swL < 3.5 ) {
			alb = hsh > 0.988 ? vec3( 0.27, 0.165, 0.105 ) : 0.9 * uStone * ( 0.78 + 0.44 * fract( hsh * 7.7 ) ) * mix( vec3( 1.05, 0.99, 0.93 ), vec3( 0.95, 1.0, 1.06 ), fract( hsh * 31.0 ) );
			alb *= tone;
			alb *= 0.86 + 0.28 * swM.r;
		} else if ( wall ) {
			alb = ( swL > 4.5 ? uBrick : uStone ) * ( 0.5 + S.z ) * ( 0.88 + 0.24 * swM.r );
		} else if ( swL < 7.5 ) {
			// Timber: grey where the sun has it, brown in the shade.
			alb = mix( vec3( 0.2, 0.135, 0.085 ), vec3( 0.31, 0.27, 0.22 ), clamp( 0.35 + 0.6 * swGN.y + 0.5 * ( hsh - 0.5 ), 0.0, 1.0 ) ) * ( 0.55 + 0.9 * S.z );
		} else {
			alb = hsh > 0.8 ? vec3( 0.36, 0.28, 0.18 ) : hsh > 0.5 ? mix( vec3( 0.27, 0.115, 0.085 ), vec3( 0.43, 0.3, 0.225 ), clamp( smoothstep( 0.3, 0.75, swN.g ) * 0.7 + 0.35 * swM.b * abs( swGN.y ), 0.0, 1.0 ) ) : vec3( 0.56, 0.47, 0.34 );
			alb *= tone * ( 0.86 + 0.28 * swM.g );
		}
		alb *= mix( 0.5, 1.0, S.w );
		swCav = S.w;
		if ( wall && vW.x > 0.01 ) {
			// The broken lip of the plaster: pale and crumbling outside, its shadow inside.
			alb *= 1.0 + 0.16 * smoothstep( 0.0, 0.03, keep ) * ( 1.0 - smoothstep( 0.04, 0.12, keep ) );
			alb *= 1.0 - 0.45 * ( 1.0 - smoothstep( 0.0, 0.1, - keep ) ) * step( keep, 0.0 );
			swLip = smoothstep( -0.035, 0.035, keep ) * 0.022;
		}
		#if SW_TIER >= 1
		if ( swL < 6.5 ) {
			// Runs under the wall top, sills and beams: dark washes with pale edges.
			// (World space: a tangent from the normal turns every bump into contour lines.)
			vec4 sk = swTex( vWPos * vec3( 2.9, 0.17, 2.9 ) + 3.5 );
			float run = exp( - ledge / ( 0.35 + 2.4 * sk.a ) ) * smoothstep( 0.42, 0.7, sk.b ) * ( 1.0 - swUp ) * ( 1.0 - indoors );
			alb *= 1.0 - 0.38 * run;
			alb *= 1.0 + 0.1 * smoothstep( 0.62, 0.75, sk.g ) * ( 1.0 - swUp );
		}
		#endif
		// Foot of the wall: damp-dark contact, a pale salt line above it.
		float ov = over + ( swM.b - 0.5 ) * 0.3;
		if ( swL < 6.5 && indoors < 0.5 ) {
			alb *= 1.0 - 0.2 * ( 1.0 - smoothstep( 0.05, 0.6, ov ) ) * ( 1.0 - swUp );
			alb = mix( alb, alb * 1.25 + 0.03, 0.55 * smoothstep( 0.3, 0.45, ov ) * ( 1.0 - smoothstep( 0.5, 0.75, ov ) ) * smoothstep( 0.45, 0.7, swM.a ) );
		}
		vec3 sandA = uSand * ( 0.6 + 0.11 * swN.r ) * ( 0.9 + 0.2 * S.z );
		// What clings to a wall is the pale dust of the sand, not its full colour.
		sandA = mix( vec3( dot( sandA, vec3( 0.2126, 0.7152, 0.0722 ) ) ), sandA, mix( 0.7, 1.0, swUp ) );
		// Dust on upward faces and in the hollows of ledges.
		swDust = smoothstep( 0.55, 0.95, swGN.y + 0.35 * ( swM.a - 0.5 ) ) * ( swL > 7.5 ? 0.12 : 0.24 + 0.2 * swM.r + ( wall ? 0.3 : 0.75 ) * ( 1.0 - S.w ) );
		float line = over + ( S.z - 0.5 ) * 0.03 - ( 1.0 - S.w ) * 0.02 + ( swM.g - 0.5 ) * 0.09 + ( swN.g - 0.5 ) * 0.06;
		swFoot = 1.0 - smoothstep( 0.0, mix( 0.07, 0.03, swUp ), line );
		// Well under it an upright face is stone again: where the wind has opened the foot one
		// sees a footing, not a wedge of sand.
		#ifdef SW_RUIN
			swFoot *= smoothstep( -0.1, -0.03, line );
		#else
			swFoot *= mix( smoothstep( -0.1, -0.03, line ), 1.0, swUp );
		#endif
		// Above the line grains still cling to every rough place, thinning out over a hand or two.
		swDust = max( swDust, 0.5 * ( 1.0 - swUp ) * smoothstep( -0.1, -0.03, line ) * ( 1.0 - smoothstep( 0.0, 0.14 + 0.3 * swN.b, line + 0.12 * ( S.w - 0.8 ) ) ) );
		swDust = max( swDust, swFoot );
		alb = mix( alb, sandA, swDust );
		// From afar a house is as dusty as the ground: no brick-red specks on the horizon.
		alb = mix( alb, sandA, 0.45 * smoothstep( 90.0, 480.0, swDist ) );
	}
	diffuseColor.rgb = alb;
`;

/**
 * Base colours of a site's materials from the sand it stands on: the bricks were made of it.
 * @param {THREE.Color} sand linear sand albedo
 */
export function siteColors(sand) {
  const l = 0.2126 * sand.r + 0.7152 * sand.g + 0.0722 * sand.b;
  const mix = (k, r, g, b, v) => new THREE.Color((l + (sand.r - l) * k) * r * v, (l + (sand.g - l) * k) * g * v, (l + (sand.b - l) * k) * b * v);
  return {
    mud: mix(0.66, 1.02, 0.98, 0.94, 0.56),
    brick: mix(0.8, 1.02, 0.9, 0.82, 0.42),
    stone: mix(0.5, 1.0, 0.98, 0.97, 0.43),
  };
}

/**
 * @param {{ tier: () => number, sand: THREE.Color, atmo: any, near?: number, far?: number, loose?: boolean, ruin?: boolean }} o
 *   near, far: draw only between these distances (0: no limit); loose, ruin: instanced stones
 */
export function createStructureMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  m.name = 'sandwake-structure';
  const c = siteColors(o.sand);
  const uniforms = {
    uMason: masonUniform,
    uNoise3: { value: getBeaconNoise() },
    uSand: { value: o.sand },
    uMud: { value: c.mud },
    uBrick: { value: c.brick },
    uStone: { value: c.stone },
    uBounceCol: o.atmo.uBounceCol,
    uExposure: o.atmo.uExposure,
    uNight: o.atmo.uNight,
    uBand: { value: new THREE.Vector2(o.near ?? 0, o.far ?? 0) },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.defines = { ...(shader.defines || {}), SW_TIER: String(o.tier()) };
    if (o.loose) shader.defines.SW_LOOSE = '';
    if (o.ruin) shader.defines.SW_RUIN = '';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}${o.loose ? 'attribute vec2 aLoose;\n' : ''}${o.ruin ? 'attribute float aGround;\n' : ''}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE_GLSL}\n${MASON_GLSL}\n${FRAG_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${COLOR}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = swRough;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	#if SW_TIER >= 1
		normal = swBump( - vViewPosition, normal, swLip * ( 1.0 - swDust ) );
	#endif
	normal = swSlopeNormal( normal, - vViewPosition, vMuv, swSlope * ( 1.0 - 0.75 * swDust ) );
	// Sand banked against the foot lies flat: it is lit like the ground, not like the wall.
	normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), 0.75 * swFoot ) );`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
	totalEmissiveRadiance += vec3( 1.0, 0.46, 0.13 ) * swGlow * 2.1 * smoothstep( 0.25, 0.9, uNight ) / max( uExposure, 0.05 );`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
	{
		// Sand bounce on outside faces, then the baked occlusion (half of it on direct light).
		float swAo = vW.z;
		reflectedLight.indirectDiffuse += diffuseColor.rgb * uBounceCol * 0.55 * ( 0.6 - 0.4 * mix( vWN.y, 1.0, swFoot ) ) * ( 1.0 - vS.w );
		reflectedLight.indirectDiffuse *= swAo;
		reflectedLight.indirectSpecular *= swAo;
		reflectedLight.directDiffuse *= mix( 1.0, swAo, 0.5 ) * mix( 0.22, 1.0, swCav * swCav );
	}`);
  };
  m.customProgramCacheKey = () => `sandwake-structure-9-${o.tier()}${o.loose ? '-loose' : ''}${o.ruin ? '-ruin' : ''}`;
  return m;
}

export { GLOW, DARK };
