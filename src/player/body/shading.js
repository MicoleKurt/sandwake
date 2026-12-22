/**
 * Light and materials on the Caller's body (docs/specs/body-realism.md items 1 and 3).
 *
 * `patchBodyShader` is called at the end of every rider material's `onBeforeCompile`
 * (riderMesh.js `riderShader`) and adds, by material key and quality tier:
 * - a sun rim on fibre (cloak, hair, linen, sash; weaker on skin and leather), shadowed by
 *   terrain and cascades so it vanishes in shade and fades in a storm;
 * - ground bounce that knows where the ground is (strongest low on the body and on downward
 *   faces; darker on the side away from the sun, where his own shadow lies on the sand);
 * - dust by the world normal (shoulders, hood top, toe caps) and, Medium and up, a sand film
 *   on the windward side in a storm; dusty parts are matte;
 * - the cloak's fold shading (`aFold`), translucency that only single layers pass, a
 *   ragged dust tide line, warp and weft streaks (Medium and up) and an antialiased hem with
 *   two tears (the thread fringe only close up);
 * - leather separated by rest-space zone (jerkin, bracers and belt, suede boots) and, Medium
 *   and up, specular antialiasing and a wrinkle field at elbows, waist, knees and ankles.
 *
 * Shader tiers are `#define BODY_TIER` 0 (Low) to 3 (Ultra), carried in the program cache
 * key (riderMesh.js `customProgramCacheKey`).
 * @module player/body/shading
 */
import * as THREE from 'three';

const TIERS = { low: 0, medium: 1, high: 2, ultra: 3 };

/**
 * Debug switches for the cloak's shading terms (ctx.debug.cape.shade, captures only): x drops the
 * rider's self-shadow, y the sun shadow on the translucency, z the sun shadow everywhere on it, w the fold term.
 */
export const capeShadeDebug = { value: new THREE.Vector4() };
let tier = 1;

/** Shader tier for a quality preset name. */
export function bodyTierOf(preset) {
  return TIERS[preset] ?? 1;
}

/** The current body shader tier (program cache key). */
export function bodyTier() {
  return tier;
}

/**
 * Set the tier for a preset; when it changes, every rider material recompiles.
 * @param {string} preset
 * @param {object} [mats] the rider's material table
 */
export function setBodyTier(preset, mats) {
  const t = bodyTierOf(preset);
  if (t === tier) return false;
  tier = t;
  if (mats) for (const m of Object.values(mats)) if (m && m.isMaterial) m.needsUpdate = true;
  return true;
}

/** Fibre rim strength by material key (spec item 3, K_FUZZ). */
export const FUZZ = { cloak: 0.55, hair: 0.6, cloth: 0.3, sash: 0.25, 'sash-tail': 0.25, skin: 0.18, leather: 0.08, bone: 0.05, rope: 0.2 };
/**
 * Dust on upward faces by material key. Almost none on the simulated cloak (review round 2):
 * dust keyed on the world normal swept over the cloth as it swung, dark brown smears that
 * slid across the back in a turn and wavy bands where the folds tilt up; its dust is the tide
 * line fixed to the cloth.
 */
const DUST_UP = { cloak: 0.04, cloth: 0.22, leather: 0.22, sash: 0.08, 'sash-tail': 0.08 };

/**
 * Tune the rider's materials and colours for body realism, and add the shared body
 * uniforms. Call once, after `createMaterials()` and before any geometry is coloured.
 * @param {object} mats rider material table (riderMesh.js createMaterials)
 * @param {Record<string, THREE.Color>} COLORS rider palette (edited in place)
 * @param {string} preset quality preset
 */
export function tuneBodyMaterials(mats, COLORS, preset) {
  tier = bodyTierOf(preset);
  const sh = mats.shared;
  if (!sh.uCStorm) {
    sh.uCStorm = { value: 0 };
    sh.uCWindDir = { value: new THREE.Vector3(1, 0, 0) };
    sh.uCFeetY = { value: 0 };
  }
  // Separate the dark parts by value as well as by response (character-direction values).
  COLORS.jerkin.set(0x2f2925);
  COLORS.jerkinSide.set(0x28221e);
  COLORS.bracer.set(0x4a3526);
  COLORS.belt.set(0x4a3526);
  COLORS.boot.set(0x4a3a2e);
  COLORS.trousers.set(0x413c36);
  // Oiled leather: one broad highlight on the jerkin (zones refine it in the shader).
  mats.leather.roughness = 0.46;
  mats.leather.clearcoat = 0.25;
  mats.leather.clearcoatRoughness = 0.5;
  mats.cloth.sheen = 0.2;
  mats.cloak.roughness = 0.94;
  // A finer weave relief: the twill reads as cloth, not basket work (v2/cape R10).
  if (mats.cloak.normalScale) mats.cloak.normalScale.set(0.35, 0.35);
  mats.brass.roughness = 0.35;
}

/**
 * Per-frame body uniforms: storm, wind direction (world, where the air goes) and the height
 * of the feet. Allocation-free.
 * @param {object} shared rider shared uniforms
 * @param {object} world ctx.world
 * @param {number} feetY world height of the feet
 */
export function updateBodyUniforms(shared, world, feetY) {
  if (!shared.uCStorm) return;
  shared.uCStorm.value = world?.storm ?? 0;
  const d = world?.wind?.dir;
  if (d) {
    const l = Math.hypot(d.x, d.y) || 1;
    shared.uCWindDir.value.set(d.x / l, 0, d.y / l);
  }
  shared.uCFeetY.value = feetY;
}

const HEAD = /* glsl */ `
uniform float uCStorm;
uniform vec3 uCWindDir;
uniform float uCFeetY;
float gCDust = 0.0;
float gCBoot = 0.0;
`;

const FUNCS = /* glsl */ `
float cBounceK( vec3 nW ) {
	float h = vCWorld.y - uCFeetY;
	float b = ( 0.5 - 0.5 * nW.y ) * mix( 1.25, 0.6, clamp( h / 1.8, 0.0, 1.0 ) );
	float ll = length( uCLightW.xz );
	float nl = length( nW.xz );
	if ( ll > 1e-3 && nl > 1e-3 ) b *= 1.0 - 0.5 * clamp( dot( nW.xz / nl, - uCLightW.xz / ll ), 0.0, 1.0 ) * ( 1.0 - smoothstep( 0.3, 1.0, h ) );
	return b;
}
`;

const WRINKLE = /* glsl */ `
// Wrinkles of 6 to 10 cm at the joints (rest space, metres), 2 to 4 mm high.
float cWrinkle( vec3 p ) {
#if BODY_TIER >= 1
	float ax = abs( p.x );
	float elbow = smoothstep( 0.15, 0.19, ax ) * ( 1.0 - smoothstep( 0.0, 0.06, abs( p.y - 1.15 ) ) );
	float waist = ( 1.0 - smoothstep( 0.0, 0.06, abs( p.y - 1.04 ) ) ) * step( ax, 0.2 );
	float knee = ( 1.0 - smoothstep( 0.0, 0.06, abs( p.y - 0.5 ) ) ) * smoothstep( -0.01, 0.03, p.z ) * step( ax, 0.17 );
	float ankle = ( 1.0 - smoothstep( 0.0, 0.06, abs( p.y - 0.15 ) ) ) * step( p.y, 0.3 );
	float m = elbow + waist + knee + ankle;
	if ( m < 0.001 ) return 0.0;
	return 0.003 * m * sin( p.y * 80.0 + 2.5 * sin( p.x * 31.0 + p.z * 23.0 ) );
#else
	return 0.0;
#endif
}
`;

/**
 * Add the body terms to a rider material's shader. Called at the end of `onBeforeCompile`
 * with the fragment source built so far; returns the new fragment source (the vertex
 * source is edited on `sh`).
 * @param {{ vertexShader: string, uniforms: object }} sh
 * @param {string} fs fragment source
 * @param {{ key: string }} o rider shader options
 * @param {number} [t] tier
 * @returns {string}
 */
export function patchBodyShader(sh, fs, o, t = tier) {
  const key = o.key;
  const surf = fs.includes('varying vec3 vRest;');
  const cloak = key === 'cloak';
  if (!sh.uniforms.uCStorm) return fs;
  if (cloak) sh.uniforms.uCDbg = capeShadeDebug;
  fs = fs.replace('#include <common>', `#include <common>\n#define BODY_TIER ${t}\n${HEAD}${cloak ? 'varying float vCFold;\nuniform vec4 uCDbg;\n' : ''}`);
  fs = fs.replace('void main() {', `${FUNCS}${surf ? WRINKLE : ''}\nvoid main() {`);
  if (cloak) {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFold;\nvarying float vCFold;\nuniform vec4 uCDbg;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvCFold = aFold * ( 1.0 - uCDbg.w );');
  }

  // Sun rim on fibre, inside the directional loop where the shadowed sun is known.
  const kf = FUZZ[key] ?? 0;
  if (kf > 0) {
    const rim = `
		{
			float cNv = saturate( dot( geometryNormal, geometryViewDir ) );
			float cBack = saturate( - dot( geometryViewDir, directLight.direction ) * 0.5 + 0.5 );
			float cWrap = saturate( ( dot( geometryNormal, directLight.direction ) + 0.45 ) / 1.45 );
			float cRim = pow( 1.0 - cNv, 3.0 ) * mix( 0.25, 1.0, cBack * cBack ) * cWrap;
			reflectedLight.directDiffuse += RECIPROCAL_PI * ${kf.toFixed(3)} * mix( diffuseColor.rgb, vec3( 0.80, 0.72, 0.60 ), 0.4 ) * gCSun * gCMain * mix( 1.0, gCSelf, 0.5 ) * cRim * ( 1.0 - 0.8 * uCStorm );
		}`;
    if (fs.includes('gCMain = swSunShadow;')) fs = fs.replace('gCMain = swSunShadow;', `gCMain = swSunShadow;${rim}`);
    else if (fs.includes('directLight.color *= gCMain;')) fs = fs.replace('directLight.color *= gCMain;', `directLight.color *= gCMain;${rim}`);
  }

  // Bounce from the sand by height above the feet and by side.
  fs = fs.replace('uCBounce * ( 0.6 - 0.4 * nW.y )', 'uCBounce * cBounceK( nW )');

  if (cloak) {
    // Doubled cloth in the fold valleys passes a little less light (review round 2: capped at
    // 15 %; the deeper painted valley term drew dark streaks and bands across the back).
    fs = fs.replace('* pow( bk, 0.8 );', '* pow( bk, 0.8 ) * ( 1.0 - 0.15 * vCFold ) * 1.3;');
    fs = fs.replace('directLight.color *= swSunShadow;', 'directLight.color *= mix( swSunShadow, 1.0, uCDbg.z );');
    fs = fs.replace('gCMain = swSunShadow;', 'gCMain = mix( swSunShadow, 1.0, uCDbg.z );');
    // The body's shadow seen through the cloth: a soft core of at most 30 % (the shadow map's
    // texel steps at the body's outline showed as zigzag bands at full contrast).
    fs = fs.replace('float occ = 0.35 + 0.65 * callerSelfAt( 0.05, bk, 14.0 );', 'float occ = 0.7 + 0.3 * callerSelfAt( 0.05, bk, 14.0 );');
    // The sun shadow on the light through the cloth at 35 %: when the sun is behind the Caller the
    // cloak's back lies in the shadow of the body and of its own inner layer 3 mm away, and the
    // cascade's edges crossing the folds drew hard wavy bands across the back (review round 2);
    // the body's soft core above carries that shadow instead.
    fs = fs.replace('* gCSun * gCMain * occ *', '* gCSun * mix( mix( 1.0, gCMain, 0.35 ), 1.0, uCDbg.y ) * occ *');
    // The darned repairs a faint tone, not dark squares on the back.
    fs = fs.replace('diffuseColor.rgb * vec3( 0.86, 0.84, 0.8 ), pt );', 'diffuseColor.rgb * vec3( 0.95, 0.94, 0.92 ), pt );');
    fs = fs.replace('gCSelf = callerSelf( dot( geometryNormal, directLight.direction ) );', 'gCSelf = mix( callerSelf( dot( geometryNormal, directLight.direction ) ), 1.0, uCDbg.x );');
    
    // The dust ramp gives way to the tide line below.
    fs = fs.replace(/smoothstep\( 0\.0, 1\.0, vDirt \* \( 0\.7 \+ 0\.6 \* dB \) \) \* [0-9.]+ \);/, '0.0 );');
    // A narrower sun-worn hem band (the dust tide line carries the rest).
    fs = fs.replace('smoothstep( 0.86, 0.95, g.y );', 'smoothstep( 0.9, 0.96, g.y ) * 0.5;');
    // Stitches only where they resolve (no dotted rectangles at 5 m).
    fs = fs.replace(
      'float dash = step( 0.5, fract( ( vMUv.x + vMUv.y ) * 90.0 ) );',
      'float dash = step( 0.5, fract( ( vMUv.x + vMUv.y ) * 90.0 ) ) * ( 1.0 - smoothstep( 0.0018, 0.0035, fwidth( vMUv.x + vMUv.y ) ) );',
    );
  }
  if (surf) {
    // Thread slub fades sooner (no moire in close views).
    fs = fs.replace(/smoothstep\( 0\.3, 0\.8, max\( fwidth\( s([ab])\.x \)/g, 'smoothstep( 0.15, 0.5, max( fwidth( s$1.x )');
    if (key === 'leather') fs = fs.replace('1.0 - 0.85 * smoothstep( 1.2, 3.5, length( vViewPosition ) )', '1.0 - smoothstep( 1.2, 3.5, length( vViewPosition ) )');
    fs = fs.replace(/float hC = ([0-9.]+) \* cCrease\( vRest \* 6\.0 \);/, 'float hC = $1 * cCrease( vRest * 6.0 ) + cWrinkle( vRest );');

    // Colour: weave streaks on the cloak, dust by the normal and the wind.
    const up = DUST_UP[key] ?? 0.15;
    let col = `
	{
		vec3 cNW = inverseTransformDirection( normalize( vNormal ), viewMatrix );
		float cUp = smoothstep( 0.3, 0.95, cNW.y );
		float cDn = 0.65 + 0.7 * cNoise( vMUv * 5.0 + 3.1 );
		float dust = ${up.toFixed(3)} * cUp;
#if BODY_TIER >= 1
		dust += ${cloak ? "0.16 * uCStorm * smoothstep( -0.4, 1.0, dot( cNW, - uCWindDir ) )" : "0.55 * uCStorm * smoothstep( 0.1, 0.8, dot( cNW, - uCWindDir ) )"};
#endif`;
    if (cloak) {
      col += `
		float cTide = smoothstep( 0.84, 0.96, vDirt + 0.07 * cNoise( vMUv * 6.0 ) );
		dust += 0.3 * cTide + 0.04 * vCFold * vDirt;
#if BODY_TIER >= 1
		vec2 cWp = vMUv * vec2( 70.0, 8.0 );
		// One warp streak octave on metric UVs (fixed to the cloth, constant pitch).
		float cFa = 1.0 - smoothstep( 0.3, 0.8, max( fwidth( cWp.x ), fwidth( cWp.y ) ) );
		diffuseColor.rgb *= 1.0 + 0.1 * ( cNoise( cWp ) - 0.5 ) * cFa;
#endif`;
    }
    if (key === 'leather') {
      col += `
		gCBoot = 1.0 - smoothstep( 0.47, 0.51, vRest.y );
		// The soles and welts carry sand.
		dust += 0.45 * ( 1.0 - smoothstep( 0.0, 0.035, vRest.y ) );`;
    }
    col += `
		gCDust = clamp( dust * cDn, 0.0, 0.85 );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.42, 0.31, 0.17 ), gCDust );
	}
	#include <alphamap_fragment>`;
    fs = fs.replace('#include <alphamap_fragment>', col);
  }
  if (cloak) {
    // An antialiased hem: a clean uneven curve with two shallow tears. The cut is a one-pixel
    // alpha ramp that alpha to coverage turns into coverage (riderMesh.js hook H2, MSAA presets).
    // Review round 2: the cut is analytic at every distance (the fringe texture's texels were
    // magnified into 4 to 8 pixel blocks close up and hard-cut by the alpha test). High and
    // Ultra add loose threads built here from the grid coordinate, each with a one-pixel ramp
    // on both sides, so alpha to coverage has a smooth edge to work with; Low and Medium (no
    // MSAA) keep the smooth curve alone. Above the cut a 3.5 mm turned edge, a little darker,
    // with the roll of the fold catching the light just over it.
    fs = fs.replace(
      '#include <alphamap_fragment>',
      `{
		float cE = 0.935 + 0.018 * sin( vCU1.x * 14.451326 + 1.1 ) + 0.008 * sin( vCU1.x * 33.300882 + 0.4 ) + 0.003 * sin( vCU1.x * 86.079639 + 2.0 );
		// Two shallow, rounded tears (a worn notch, not a spike): smooth bells 3 and 2 cm deep.
		float cT0 = 1.0 - smoothstep( 0.0, 0.03, abs( vCU1.x - 0.31 ) );
		float cT1 = 1.0 - smoothstep( 0.0, 0.025, abs( vCU1.x - 0.78 ) );
		float cT = 0.028 * cT0 * cT0 + 0.018 * cT1 * cT1;
		float cFw = max( fwidth( vCU1.y ), 1e-6 );
		float cD = cE - cT - vCU1.y;
		float cA = clamp( cD / cFw + 0.5, 0.0, 1.0 );
		// Metres per unit of v (the metric UVs run down the cloth at a near-constant rate).
		float cL = clamp( fwidth( vMUv.y ) / cFw, 0.5, 2.0 );
		float cDm = cD * cL;
		float cDmW = max( fwidth( cDm ), 1e-6 );
		// The turned edge: a 3.5 mm doubled band, 14 % darker, faded where it is under a pixel.
		float cRes = smoothstep( 0.6, 1.5, 0.0035 / cDmW );
		float cBand = 1.0 - clamp( ( cDm - 0.0035 ) / cDmW + 0.5, 0.0, 1.0 );
		float cRoll = clamp( 1.0 - abs( cDm - 0.0045 ) / max( 0.0012, cDmW ), 0.0, 1.0 );
		diffuseColor.rgb *= 1.0 + cRes * ( 0.08 * cRoll - 0.14 * cBand );
#if BODY_TIER >= 2
		// Loose threads under the cut: one per 4 to 5 mm, under half of them hanging 0.3 to 1.5
		// cm, tapering to the tip; shown only where a thread is wider than about 1.3 pixels.
		float cQ = vCU1.x * 230.0;
		float cQw = max( fwidth( cQ ), 1e-5 );
		float cNear = 1.0 - smoothstep( 0.2, 0.32, cQw );
		if ( cNear > 0.0 && cD < 0.0 ) {
			float cI = floor( cQ );
			float cH = fract( sin( cI * 12.9898 + 4.1 ) * 43758.5453 );
			float cLen = step( 0.55, cH ) * ( 0.003 + 0.012 * cH * cH );
			float cTip = clamp( - cD / max( cLen, 1e-4 ), 0.0, 1.0 );
			float cX = abs( fract( cQ ) - 0.5 + 0.12 * ( cH - 0.5 ) * cTip );
			float cWx = clamp( ( 0.16 * ( 1.0 - 0.55 * cTip ) - cX ) / cQw + 0.5, 0.0, 1.0 );
			float cWy = clamp( ( cLen + cD ) / cFw + 0.5, 0.0, 1.0 );
			cA = max( cA, cWx * cWy * cNear );
		}
#endif
		diffuseColor.a *= cA;
	}`,
    );
  }

  // Roughness: zones on leather, dust is matte, specular antialiasing (Medium and up).
  let rough = '';
  if (key === 'leather') {
    rough += `
	{
		float cBelt = smoothstep( 0.88, 0.9, vRest.y ) * ( 1.0 - smoothstep( 1.03, 1.05, vRest.y ) );
		float cArm = smoothstep( 0.165, 0.185, abs( vRest.x ) ) * step( 0.55, vRest.y );
		roughnessFactor = mix( mix( 0.46, 0.42, max( cBelt, cArm ) ), 0.8, gCBoot );
	}`;
  }
  if (surf) rough += '\n\troughnessFactor = mix( roughnessFactor, 1.0, gCDust );';
  if (key === 'leather' || key === 'brass') {
    rough += `
#if BODY_TIER >= 1
	{
		vec3 cdx = dFdx( normal );
		vec3 cdy = dFdy( normal );
		float cK = min( 0.18, 0.5 * ( dot( cdx, cdx ) + dot( cdy, cdy ) ) );
		roughnessFactor = sqrt( min( 1.0, roughnessFactor * roughnessFactor + cK ) );
	}
#endif`;
  }
  if (rough) fs = fs.replace('#include <lights_physical_fragment>', `${rough}\n\t#include <lights_physical_fragment>`);
  if (key === 'leather') fs = fs.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\tmaterial.clearcoat *= 1.0 - gCBoot;\n\tmaterial.clearcoat *= 1.0 - gCDust;');

  if (cloak) {
    fs = fs.replace(
      'vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
      '// Fold valleys darken through their real normals; only a mild occlusion on the sky light.\n\treflectedLight.indirectDiffuse *= 1.0 - 0.12 * vCFold;\n\tvec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
    );
  }
  return fs;
}
