/**
 * The far LOD of the seven spires (spec beacon-realism B3 far, T7): beyond FAR_START every
 * spire is drawn by one instanced draw, a camera-facing shaft strip and a hoop bar. The mesh
 * itself is sub-pixel there and breaks into a faint one-pixel ghost; this keeps the silhouette:
 * the shaft at least 1.5 px wide and the hoop at least 1 px tall, with the alpha scaled by the
 * true over the drawn width (energy kept, so it never reads as a ruled line), lit by the sun
 * and sky from the atmosphere uniforms and fogged like the terrain behind it. The depth is
 * clamped to the far plane like the beam's.
 * @module world/beaconLook/farSpire
 */
import * as THREE from 'three';
import { fogUniforms } from '../sky.js';

/** Horizontal distance (m) where the far LOD takes over from the mid mesh. */
export const FAR_START = 1500;
/** Cross-fade band (m) below FAR_START. */
export const FAR_FADE = 200;

/** Shaft rows (v = 0..1) and the hoop bar (part = 1). */
export function buildFarGeometry() {
  const pos = [];
  const part = [];
  const idx = [];
  const rows = 6;
  for (let j = 0; j <= rows; j++) {
    pos.push(-1, j / rows, 0, 1, j / rows, 0);
    part.push(0, 0);
    if (j < rows) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const b = pos.length / 3;
  pos.push(-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0);
  part.push(1, 1, 1, 1);
  idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(idx);
  return g;
}

const VERT = /* glsl */ `
attribute float aPart;
attribute vec3 iBase;   // plinth surface + pedestal top
attribute vec4 iDim;    // H, foot side, top side, hoop height
attribute vec4 iHoop;   // hoop radius, band, fade 0..1, lit 0..1
uniform float uTanHalfFov;
uniform float uViewportH;
varying float vA;
varying float vPart;
varying float vV;
varying vec3 vN;
varying float vLit;
#include <common>
#include <fog_pars_vertex>
void main() {
	vec3 toCam = cameraPosition - iBase;
	toCam.y = 0.0;
	float dist = max( length( toCam ), 1.0 );
	vec3 dir = toCam / dist;
	vec3 right = vec3( dir.z, 0.0, - dir.x );
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	vec3 wp;
	float a = iHoop.z;
	if ( aPart < 0.5 ) {
		float v = position.y;
		// Apparent half-width of a triangular prism (about 0.8 of the side on average).
		float hwT = mix( iDim.y, iDim.z, v ) * 0.42;
		float hw = max( hwT, 0.75 * px );
		a *= hwT / hw;
		wp = iBase + vec3( 0.0, v * ( iDim.x + 3.0 ), 0.0 ) + right * position.x * hw;
		vV = v;
	} else {
		float hwT = iHoop.x + 0.45;
		float ht = iHoop.y * 0.5;
		float hh = max( ht, 0.5 * px );
		a *= ht / hh;
		wp = iBase + vec3( 0.0, iDim.w, 0.0 ) + right * position.x * hwT + vec3( 0.0, position.y * hh, 0.0 );
		vV = 0.5;
	}
	vA = a;
	vPart = aPart;
	vN = dir;
	vLit = iHoop.w;
	vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSunE;
uniform vec3 uSkyCol;
uniform float uSkyE;
uniform vec3 uBounceCol;
varying float vA;
varying float vPart;
varying float vV;
varying vec3 vN;
varying float vLit;
#include <common>
#include <fog_pars_fragment>
void main() {
	if ( vA <= 0.002 ) discard;
	// Sunlit side and shade side of the shaft: the face toward the camera, half turned.
	vec3 alb = vPart < 0.5 ? vec3( 0.105, 0.083, 0.066 ) * mix( 1.15, 0.9, vV ) : vec3( 0.1, 0.062, 0.03 );
	float ndl = max( dot( normalize( vN + vec3( 0.0, 0.05, 0.0 ) ), uSunDir ), 0.0 ) * 0.75 + 0.1 * max( uSunDir.y, 0.0 );
	vec3 E = uSunCol * uSunE * ndl + uSkyCol * uSkyE * 0.55 + uBounceCol * 0.45;
	gl_FragColor = vec4( alb * E * RECIPROCAL_PI, 1.0 );
	#include <fog_fragment>
	// Premultiplied coverage: the energy of the true width spread over the drawn pixels.
	gl_FragColor = vec4( gl_FragColor.rgb * vA, vA );
}
`;

/**
 * @param {Record<string, {value: any}>} view uTanHalfFov, uViewportH
 * @param {Record<string, {value: any}>} atmo the sky's shared uniforms
 */
export function createFarMaterial(view, atmo) {
  return new THREE.ShaderMaterial({
    name: 'sandwake-beacon-far',
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      ...fogUniforms(),
      ...view,
      uSunDir: atmo.uSunDir ?? { value: new THREE.Vector3(0, 1, 0) },
      uSunCol: atmo.uSunCol ?? { value: new THREE.Color(1, 1, 1) },
      uSunE: atmo.uSunE ?? { value: 3 },
      uSkyCol: atmo.uSkyCol ?? { value: new THREE.Color(0.5, 0.6, 0.8) },
      uSkyE: atmo.uSkyE ?? { value: 0.75 },
      uBounceCol: atmo.uBounceCol ?? { value: new THREE.Color(0.5, 0.4, 0.3) },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthWrite: false,
    depthTest: true,
    fog: true,
    side: THREE.DoubleSide,
  });
}
