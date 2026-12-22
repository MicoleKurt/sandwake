/**
 * Skin shading for the Caller's face (docs/specs/face-realism.md 4), layered on top of the
 * rider shader (own shadow map, cascades, fog, baked AO):
 *  - diffuse wrapped by curvature, strongest in red (light scattered under the skin), only
 *    toward the terminator so lit skin keeps its albedo;
 *  - a red-shifted shadow edge: the penumbra of the own and sun shadows bleeds warm;
 *  - coloured occlusion: creases go warm, not grey;
 *  - a soft sky fuzz on grazing edges (High and Ultra) so a cheek against the sky is not a
 *    clay outline.
 */
import * as THREE from 'three';

const SKIN_GLSL = /* glsl */ `
varying float vCurv;
varying float vThin;
// Three wrapped lobes, widest in red (light scattered under the skin), each with its own
// normal: the smooth vertex normal for red, half way for green, the detail normal for blue, so
// pores stay crisp in the highlight but do not grain the diffuse (spec v2 5).
vec3 faceSkinIrr( vec3 ndl, vec3 col ) {
	float sh = clamp( gCSelf * gCMain, 0.0, 1.0 );
	vec3 Lc = sh > 0.002 ? col / sh : gCSun;
	vec3 shT = pow( vec3( sh ), vec3( 0.96, 1.0, 1.04 ) );
	// Round 6: a little more red wrap (warmth at the terminator and in thin, curved parts).
	// v3: hardly any on flat or hollow skin, where it lit the eye sockets orange.
	vec3 w = vec3( 0.21, 0.085, 0.045 ) * ( 0.32 + 1.5 * vCurv );
	vec3 diff = clamp( ( ndl + w ) / ( 1.0 + w ), 0.0, 1.0 );
	return Lc * diff * shT;
}
`;

/**
 * Chain the skin patch after the rider shader's own onBeforeCompile.
 * @param {THREE.Material} mat
 * @param {{ fuzz: boolean, lobes?: boolean, thin?: boolean }} o read again at every compile (round 8:
 *   head.js passes getters on the live quality tier)
 */
export function patchSkin(mat, o) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCurv;\nvarying float vCurv;\nattribute float aThin;\nvarying float vThin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvCurv = aCurv;\n\tvThin = aThin;');
    let lights = THREE.ShaderChunk.lights_physical_pars_fragment
      .replace(
        'vec3 irradiance = dotNL * directLight.color;',
        `vec3 irradiance = dotNL * directLight.color;
	vec3 skinNG = dot( vNormal, vNormal ) > 1e-12 ? normalize( vNormal ) : geometryNormal;
	// (Close together: with red on the smooth normal alone every pore's far wall was an orange speck.)
	vec3 skinNR = normalize( mix( skinNG, geometryNormal, 0.62 ) + 1e-6 );
	vec3 skinNM = normalize( mix( skinNG, geometryNormal, 0.82 ) + 1e-6 );
	vec3 skinIrr = faceSkinIrr( vec3( dot( skinNR, directLight.direction ), dot( skinNM, directLight.direction ), dot( geometryNormal, directLight.direction ) ), directLight.color );
	{
		// Round 12: a low sun behind him lights a thin warm edge of the skin, as it does the hair.
		float rimV = 1.0 - clamp( dot( skinNG, geometryViewDir ), 0.0, 1.0 );
		skinIrr += gCSun * gCMain * vec3( 1.0, 0.62, 0.38 ) * 0.3 * rimV * rimV * rimV * clamp( - dot( geometryViewDir, directLight.direction ), 0.0, 1.0 );
	}${
    o.thin
      ? `
	// Thin parts (ear rim and lobe, lid edges) glow red against a low sun behind them.
	skinIrr += vThin * gCSun * vec3( 1.0, 0.3, 0.16 ) * 0.34 * clamp( ( - dot( skinNG, directLight.direction ) - 0.1 ) / 0.9, 0.0, 1.0 );`
      : ''
  }`,
      )
      .replace('reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );', 'reflectedLight.directDiffuse += skinIrr * diffuseBRDF * ( 1.0 - F );');
    if (!o.lobes) {
      lights = lights.replace(
        'vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
        'vec3 specularBRDF = 0.72 * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
      );
    }
    if (o.lobes) {
      // A second, sharper lobe (round 3: 10% at roughness 0.38; the sum held under 0.75 so the
      // skin is never oily) so highlights break up (spec v2 5).
      lights = lights.replace(
        'vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
        'vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );\n\t{\n\t\tPhysicalMaterial skinM2 = material;\n\t\tskinM2.roughness = 0.38;\n\t\tspecularBRDF = 0.62 * specularBRDF + 0.1 * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, skinM2 );\n\t}',
      );
    }
    let fs = sh.fragmentShader.replace('#include <lights_physical_pars_fragment>', `${SKIN_GLSL}\n${lights}`);
    // Safe normals: where the lid rim's normals turn into the opening, an interpolated normal or
    // a tangent frame can collapse to zero; never let a NaN reach bloom.
    fs = fs
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('vec3 normal = normalize( vNormal );', 'vec3 normal = dot( vNormal, vNormal ) > 1e-12 ? normalize( vNormal ) : vec3( 0.0, 0.0, 1.0 );'))
      .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('normal = normalize( tbn * mapN );', '{ vec3 nm = tbn * mapN; normal = dot( nm, nm ) > 1e-12 && dot( nm, nm ) < 1e12 ? normalize( nm ) : normal; }'))
      .replace('#include <opaque_fragment>', 'if ( any( isnan( outgoingLight ) ) || any( isinf( outgoingLight ) ) ) outgoingLight = vec3( 0.0 );\n#include <opaque_fragment>');
    fs = fs.replace(
      'reflectedLight.indirectDiffuse *= vAO;',
      // Coloured occlusion, and warm bounce from the sand on the under-planes (brow, nose, chin).
      'reflectedLight.indirectDiffuse *= pow( vec3( vAO ), vec3( 0.93, 0.98, 1.0 ) );\n\t{\n\t\t// Round 7: skin in shade keeps its own hue: half of the sand\'s orange is taken out of the\n\t\t// ambient light (under the brows and eyes it read as eye shadow).\n\t\tvec3 skL = vec3( 0.2126, 0.7152, 0.0722 );\n\t\tvec3 skN = diffuseColor.rgb * dot( reflectedLight.indirectDiffuse, skL ) / max( dot( diffuseColor.rgb, skL ), 1e-4 );\n\t\treflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, skN, 0.6 );\n\t}\n\t{\n\t\tvec3 skW = inverseTransformDirection( normal, viewMatrix );\n\t\treflectedLight.indirectDiffuse += diffuseColor.rgb * uCBounce * 0.11 * max( 0.0, - skW.y ) * vAO;\n\t}',
    );
    // The nostril lining (occlusion under 0.35 is only used there) falls off to a warm dark.
    fs = fs.replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb = mix( vec3( 0.3, 0.15, 0.1 ), diffuseColor.rgb, smoothstep( 0.44, 0.54, vAO ) );\n\tdiffuseColor.rgb *= mix( vec3( 0.1, 0.045, 0.033 ), vec3( 1.0 ), smoothstep( 0.22, 0.54, vAO ) );\n\t// At night and deep in shade the face sits with the sand and the cloth round it.\n\tdiffuseColor.rgb *= mix( 0.6, 1.0, clamp( dot( uCBounce, vec3( 0.3, 0.59, 0.11 ) ) * 4.0, 0.0, 1.0 ) );');
    if (o.fuzz) {
      // Pores (High and Ultra): a fine bump from a hashed field in atlas space, as a surface
      // gradient, faded out before it can alias.
      fs = fs.replace(
        '#include <clipping_planes_pars_fragment>',
        '#include <clipping_planes_pars_fragment>\nfloat fpHash( vec2 p ) { p = fract( p * vec2( 233.34, 851.73 ) ); p += dot( p, p + 23.45 ); return fract( p.x * p.y ); }\nfloat fpNoise( vec2 p ) { vec2 i = floor( p ); vec2 f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f ); return mix( mix( fpHash( i ), fpHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( fpHash( i + vec2( 0.0, 1.0 ) ), fpHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y ); }',
      );
      fs = fs.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		// Merge: the same size both ways, about 5.5 cells to the millimetre.
		vec2 pu = vNormalMapUv * vec2( 1336.0, 1556.0 );
		// (Round 8: one derivative and one map sample for all of it, and nothing below runs where the
		// finest thing it could draw is under a pixel: past about a metre the skin is only its maps.)
		float fw = length( fwidth( pu ) );
		float fade = 1.0 - smoothstep( 0.45, 1.1, fw );
		float hP = 0.0;
		// Round 3: a 1.5 mm skin grain that survives to the game camera, and pores that also
		// raise the roughness in their pits (a cavity), so no highlight is one smooth smear.
		float fadeM = 1.0 - smoothstep( 0.6, 1.4, fw * 0.22 );
		if ( fadeM > 0.0 ) {
		float gn = fpNoise( pu * 0.22 + 3.3 ) * 0.6 + fpNoise( pu * 0.5 + 1.7 ) * 0.4;
		roughnessFactor = clamp( roughnessFactor + 0.09 * ( gn - 0.5 ) * fadeM, 0.2, 0.95 );
		// Round 5: the grain also breaks the colour a little (fine variation at portrait distance).
		diffuseColor.rgb *= 1.0 - 0.11 * fadeM * ( gn - 0.5 ) * vec3( 0.8, 1.0, 1.1 );
		// Round 6: a coarser pore layer (about 0.8 mm cells, clustered by the grain) that still
		// reads at 0.6 m: small dark pits that also raise the roughness, so the sheen breaks up.
		{
			// (Round 12: turned, and the finer layer turned again: on one lattice the pits stood in rows.)
			vec2 pq = mat2( 0.82, 0.57, - 0.57, 0.82 ) * pu * 0.42;
			float fadeQ = 1.0 - smoothstep( 0.55, 1.25, fw * 0.42 );
			if ( fadeQ > 0.0 ) {
				float pc = fpNoise( pq + 11.3 ) * 0.7 + fpNoise( mat2( 0.45, - 0.89, 0.89, 0.45 ) * pq * 1.9 + 4.1 ) * 0.3;
				float pit = pow( 1.0 - pc, 4.0 ) * ( 0.6 + 0.8 * gn );
				diffuseColor.rgb *= 1.0 - 0.17 * fadeQ * pit * vec3( 0.85, 1.0, 1.05 );
				roughnessFactor = clamp( roughnessFactor + 0.24 * fadeQ * pit, 0.2, 0.95 );
			}
		}
		// Round 7: two days of stubble: hair ends 0.1 mm wide and half a millimetre long, lying down
		// the jaw, two layers of cells each holding one; they melt into the painted tone before they
		// can shimmer.
		{
			float brd = texelRoughness.r;
			vec2 mmv = vNormalMapUv * vec2( 243.0, 283.0 );
			float fadeS = 1.0 - smoothstep( 0.1, 0.3, fw * 0.182 );
			if ( brd > 0.03 && fadeS > 0.0 ) {
				float st = 0.0;
				for ( int i = 0; i < 2; i ++ ) {
					vec2 g = mmv * vec2( 2.1, 1.35 ) + ( i == 0 ? vec2( 0.0 ) : vec2( 0.47, 0.61 ) );
					g.x += 0.35 * g.y;
					vec2 c = floor( g );
					vec2 q = fract( g );
					float h1 = fpHash( c * 0.0137 + 0.5 + float( i ) * 0.17 );
					float h2 = fpHash( c * 0.0171 + 0.9 + float( i ) * 0.31 );
					// Merge: every hair its own length, lean and strength, in uneven patches.
					float h3 = fract( h1 * 13.7 + h2 * 5.3 );
					float ln = 0.09 + 0.2 * h3 * h3 + 0.05 * h2;
					float dx = abs( q.x - ( 0.25 + 0.5 * h1 ) - ( h2 - 0.5 ) * 1.7 * ( q.y - 0.5 ) );
					float dy = abs( q.y - ( 0.4 + 0.2 * h2 ) );
					st = max( st, step( fract( h1 * 7.3 + h2 * 3.1 ), brd * ( 0.35 + 0.85 * fpNoise( mmv * 0.32 + 7.7 ) ) ) * ( 0.55 + 0.45 * h1 ) * ( 1.0 - smoothstep( 0.03, 0.14, dx ) ) * ( 1.0 - smoothstep( ln * 0.6, ln, dy ) ) );
				}
				diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.06, 0.042, 0.032 ), 0.26 * st * fadeS * smoothstep( 0.03, 0.4, brd ) );
			}
		}
		// Merge: fine upright folds on the lips and a soft wet light on the lower one (lip mask in blue).
		float lipM = texelRoughness.b;
		float lipH = 0.0;
		if ( lipM > 0.02 ) {
			vec2 lq = vNormalMapUv * vec2( 243.0, 283.0 );
			float fadeL = 1.0 - smoothstep( 0.12, 0.35, fw * 0.182 );
			lq.x += 0.35 * ( fpNoise( lq * vec2( 0.5, 0.6 ) ) - 0.5 );
			float fo = fpNoise( vec2( lq.x * 1.9, lq.y * 0.55 ) + 2.1 ) * 0.65 + fpNoise( vec2( lq.x * 3.9, lq.y * 1.0 ) + 9.4 ) * 0.35;
			float cut = pow( 1.0 - fo, 2.5 );
			lipH = - 0.00016 * cut * fadeL * lipM;
			diffuseColor.rgb *= 1.0 - 0.16 * cut * fadeL * lipM;
			roughnessFactor = clamp( roughnessFactor + ( 0.1 * cut - 0.1 * smoothstep( 0.6, 0.95, lipM ) ) * lipM, 0.2, 0.95 );
		}
		{
			float pn = fade > 0.0 ? fpNoise( pu ) * 0.65 + fpNoise( mat2( 0.62, 0.78, - 0.78, 0.62 ) * pu * 2.3 + 7.1 ) * 0.35 : 1.0;
			roughnessFactor = clamp( roughnessFactor + 0.14 * fade * pow( 1.0 - pn, 3.0 ), 0.2, 0.95 );
			// Round 4: pores deep enough to read at portrait distance.
			hP = -0.00011 * fade * pow( 1.0 - pn, 3.0 ) - 0.00009 * fadeM * ( gn - 0.5 );
			hP = mix( hP, lipH, step( 0.5, lipM ) );
			diffuseColor.rgb *= 1.0 - 0.06 * fade * pow( 1.0 - pn, 4.0 );
		}
		}
		{
			vec3 dpx = dFdx( - vViewPosition );
			vec3 dpy = dFdy( - vViewPosition );
			vec3 r1 = cross( dpy, normal );
			vec3 r2 = cross( normal, dpx );
			float det = dot( dpx, r1 );
			if ( abs( det ) > 1e-14 ) {
				vec3 sg = ( dFdx( hP ) * r1 + dFdy( hP ) * r2 ) / det;
				vec3 nn = normal - sg;
				if ( dot( nn, nn ) > 1e-8 ) normal = normalize( nn );
			}
		}
	}`,
      );
      fs = fs.replace(
        '#include <aomap_fragment>',
        '#include <aomap_fragment>\n\t{\n\t\tfloat fz = 1.0 - clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );\n\t\treflectedLight.indirectDiffuse += uCSky * 0.035 * pow( fz, 4.0 ) * diffuseColor.rgb * 4.0;\n\t}',
      );
    }
    sh.fragmentShader = fs;
  };
  return mat;
}

/** Anchors the patch replaces (tests check they exist in three's chunks). */
export const SKIN_ANCHORS = ['vec3 irradiance = dotNL * directLight.color;', 'reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );', 'vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );'];
