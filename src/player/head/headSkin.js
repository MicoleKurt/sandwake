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
vec3 faceSkinIrr( float ndl, vec3 col ) {
	float sh = clamp( gCSelf * gCMain, 0.0, 1.0 );
	vec3 Lc = sh > 0.002 ? col / sh : gCSun;
	vec3 shT = pow( vec3( sh ), vec3( 0.72, 1.18, 1.50 ) );
	vec3 w = vec3( 0.30, 0.12, 0.06 ) * ( 0.5 + 2.0 * vCurv );
	vec3 diff = clamp( ( vec3( ndl ) + w ) / ( 1.0 + w ), 0.0, 1.0 );
	return Lc * diff * shT;
}
`;

/**
 * Chain the skin patch after the rider shader's own onBeforeCompile.
 * @param {THREE.Material} mat
 * @param {{ fuzz: boolean }} o
 */
export function patchSkin(mat, o) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCurv;\nvarying float vCurv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvCurv = aCurv;');
    const lights = THREE.ShaderChunk.lights_physical_pars_fragment
      .replace('vec3 irradiance = dotNL * directLight.color;', 'vec3 irradiance = dotNL * directLight.color;\n\tvec3 skinIrr = faceSkinIrr( dot( geometryNormal, directLight.direction ), directLight.color );')
      .replace('reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );', 'reflectedLight.directDiffuse += skinIrr * diffuseBRDF * ( 1.0 - F );');
    let fs = sh.fragmentShader.replace('#include <lights_physical_pars_fragment>', `${SKIN_GLSL}\n${lights}`);
    // Safe normals: where the lid rim's normals turn into the opening, an interpolated normal or
    // a tangent frame can collapse to zero; never let a NaN reach bloom.
    fs = fs
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('vec3 normal = normalize( vNormal );', 'vec3 normal = dot( vNormal, vNormal ) > 1e-12 ? normalize( vNormal ) : vec3( 0.0, 0.0, 1.0 );'))
      .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('normal = normalize( tbn * mapN );', '{ vec3 nm = tbn * mapN; normal = dot( nm, nm ) > 1e-12 && dot( nm, nm ) < 1e12 ? normalize( nm ) : normal; }'))
      .replace('#include <opaque_fragment>', 'if ( any( isnan( outgoingLight ) ) || any( isinf( outgoingLight ) ) ) outgoingLight = vec3( 0.0 );\n#include <opaque_fragment>');
    fs = fs.replace('reflectedLight.indirectDiffuse *= vAO;', 'reflectedLight.indirectDiffuse *= pow( vec3( vAO ), vec3( 0.55, 0.85, 1.0 ) );');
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
		vec2 pu = vNormalMapUv * vec2( 1500.0, 1100.0 );
		float fade = 1.0 - smoothstep( 0.3, 0.75, length( fwidth( pu ) ) );
		if ( fade > 0.0 ) {
			float pn = fpNoise( pu ) * 0.65 + fpNoise( pu * 2.3 + 7.1 ) * 0.35;
			float hP = -0.00003 * fade * pow( 1.0 - pn, 3.0 );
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
export const SKIN_ANCHORS = ['vec3 irradiance = dotNL * directLight.color;', 'reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );'];
