/**
 * The beam seen from close by and from underneath (spec beacon-realism B2, B11).
 *
 * The far beam is a camera-facing strip (beam.js); seen steeply from below it foreshortens to
 * nothing and shows its quad edges. Within about 110 m of a lit spire this column takes over:
 * a bounding prism round the axis whose fragments march the view ray through the lit cylinder
 * r(h) and add up the dust density D(h) along the chord. Looking up the axis the chord is long,
 * so the column converges overhead brighter than it reads at eye level, with no quad edge.
 * Brightness is normalised so that a side-on chord matches the far strip.
 *
 * Motes (High and up): a few hundred dust grains drifting in the light round the mouth.
 * @module world/beaconLook/beamNear
 */
import * as THREE from 'three';

/** Height of the near column above the mouth (m). Above it the column is a point overhead. */
export const NEAR_TOP = 1400;
/** Horizontal distance band (m) over which the far strip hands over to this column. */
export const NEAR_FADE = Object.freeze({ in: 60, out: 110 });

const SIDES = 14;
const RINGS = 26;

/**
 * Radius of the lit column at height h above the mouth (beam.js vertex shader, true radius).
 * @param {number} h
 * @param {number} length beam length
 * @param {number} width width multiplier
 */
export function columnRadius(h, length, width) {
  return (1 + 6 * Math.sqrt(Math.max(0, h) / length)) * width;
}

/** Unit prism: x, z on a unit circle (scaled in the shader), y = height fraction 0..1. */
export function buildNearColumnGeometry() {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= RINGS; j++) {
    const v = j === 0 ? -0.003 : Math.pow(j / RINGS, 2.2);
    for (let i = 0; i < SIDES; i++) {
      const a = (i / SIDES) * Math.PI * 2;
      pos.push(Math.cos(a), v, Math.sin(a));
    }
  }
  for (let j = 0; j < RINGS; j++)
    for (let i = 0; i < SIDES; i++) {
      const a = j * SIDES + i;
      const b = j * SIDES + ((i + 1) % SIDES);
      idx.push(a, b, b + SIDES, a, b + SIDES, a + SIDES);
    }
  // Top cap (so a ray looking straight up still ends on a back face).
  const c = pos.length / 3;
  pos.push(0, 1, 0);
  for (let i = 0; i < SIDES; i++) idx.push(RINGS * SIDES + i, RINGS * SIDES + ((i + 1) % SIDES), c);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

const COL_VERT = /* glsl */ `
uniform vec3 uBase;
uniform float uLength;
uniform float uWidth;
uniform float uTop;
varying vec3 vWPos;
void main() {
	float h = position.y * uTop;
	float r = ( 1.0 + 6.0 * sqrt( max( h, 0.0 ) / uLength ) ) * uWidth * 1.35 + 0.6;
	vec3 wp = uBase + vec3( position.x * r, h, position.z * r );
	vWPos = wp;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
}
`;

const COL_FRAG = /* glsl */ `
uniform vec3 uBase;
uniform float uLength;
uniform float uWidth;
uniform float uTop;
uniform float uGrow;
uniform float uPulse;
uniform float uNight;
uniform float uExposure;
uniform float uStorm;
uniform float uFade;
uniform float uBand;
varying vec3 vWPos;
float D( float h ) {
	float hs = h / ( 1.0 + 0.6 * max( uWidth - 1.0, 0.0 ) );
	return ( 0.65 * exp( -hs / 60.0 ) + 0.35 * exp( -hs / 500.0 ) ) * ( 1.0 - smoothstep( 0.6, 1.0, h / uLength ) );
}
void main() {
	if ( uFade <= 0.0 ) discard;
	vec3 ro = cameraPosition;
	vec3 seg = vWPos - ro;
	float tEnd = length( seg );
	vec3 rd = seg / tEnd;
	float hTop = min( uTop, uLength * uGrow );
	float rMax = ( 1.0 + 6.0 * sqrt( hTop / uLength ) ) * uWidth;
	// Interval of the ray within rMax of the axis (2D), and within the lit height.
	vec2 o2 = ro.xz - uBase.xz;
	vec2 d2 = rd.xz;
	float a = dot( d2, d2 );
	float b = dot( o2, d2 );
	float c = dot( o2, o2 ) - rMax * rMax;
	float t0 = 0.0;
	float t1 = tEnd;
	if ( a > 1e-6 ) {
		float disc = b * b - a * c;
		if ( disc <= 0.0 ) discard;
		float sq = sqrt( disc );
		t0 = max( t0, ( -b - sq ) / a );
		t1 = min( t1, ( -b + sq ) / a );
	} else if ( c > 0.0 ) discard;
	if ( abs( rd.y ) > 1e-5 ) {
		float ta = ( uBase.y - 2.0 - ro.y ) / rd.y;
		float tb = ( uBase.y + hTop - ro.y ) / rd.y;
		t0 = max( t0, min( ta, tb ) );
		t1 = min( t1, max( ta, tb ) );
	}
	if ( t1 <= t0 ) discard;
	// March the chord (jittered per pixel), samples packed toward the low dense end.
	float jit = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	float acc = 0.0;
	float wsum = 0.0;
	const int N = SW_STEPS;
	for ( int i = 0; i < N; i++ ) {
		float f = ( float( i ) + jit ) / float( N );
		float t = mix( t0, t1, f );
		vec3 p = ro + rd * t;
		float h = p.y - uBase.y;
		float r = ( 1.0 + 6.0 * sqrt( max( h, 0.0 ) / uLength ) ) * uWidth;
		float q = length( p.xz - uBase.xz );
		float inside = 1.0 - smoothstep( r * 0.82, r, q );
		float d = D( max( h, 0.0 ) ) * smoothstep( -2.0, 0.5, h );
		// Travelling finale band.
		if ( uBand >= 0.0 ) d *= 1.0 + 2.5 * exp( - pow( ( h - uBand * 900.0 ) / 40.0, 2.0 ) );
		acc += inside * d / ( 2.0 * r );
		wsum += 1.0;
	}
	float I = acc * ( t1 - t0 ) / wsum;
	// Long chords up the axis compress softly: bright overhead, never a white disc.
	float Ic = 2.4 * ( 1.0 - exp( - I / 2.4 ) );
	float lobe = 1.0 + 1.8 * pow( max( rd.y, 0.0 ), 4.0 );
	float T = 1.0 - 0.85 * uStorm;
	vec3 cCore = vec3( 0.332, 1.0, 0.791 );
	vec3 cEdge = vec3( 0.05, 0.745, 0.527 );
	vec3 col = mix( cEdge, cCore, clamp( Ic * 0.5, 0.0, 1.0 ) );
	col = mix( col, vec3( 0.86, 1.0, 0.84 ), 0.55 * ( 1.0 - uNight ) );
	float vDisp = mix( 1.1, 2.4, uNight );
	vec3 o = col * Ic * lobe * T * uPulse * vDisp * uFade;
	gl_FragColor = vec4( o / max( uExposure, 0.05 ), 1.0 );
}
`;

/**
 * @param {{ tier: number, uniforms: Record<string, {value: any}> }} o shared beam uniforms
 * @returns {THREE.ShaderMaterial}
 */
export function createNearColumnMaterial(o) {
  const own = {
    uBase: { value: new THREE.Vector3() },
    uWidth: { value: 1 },
    uTop: { value: NEAR_TOP },
    uGrow: { value: 0 },
    uPulse: { value: 1 },
    uFade: { value: 0 },
    uBand: { value: -1 },
  };
  return new THREE.ShaderMaterial({
    name: 'sandwake-beacon-beam-near',
    defines: { SW_STEPS: String(o.tier >= 2 ? 24 : 16) },
    uniforms: { ...o.uniforms, ...own },
    vertexShader: COL_VERT,
    fragmentShader: COL_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    // The prism is wound inward: front faces are its far wall, seen from outside or inside,
    // so each fragment ends the ray behind the column.
    side: THREE.FrontSide,
    fog: false,
  });
}

// --- Motes -------------------------------------------------------------------------------

const MOTE_COUNT = 360;

/** Mote seeds: x, z in the unit disc, y = height fraction, w = phase. */
export function buildMoteGeometry() {
  const pos = new Float32Array(MOTE_COUNT * 3);
  const ph = new Float32Array(MOTE_COUNT);
  let s = 0x2b1d;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < MOTE_COUNT; i++) {
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(rnd());
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = rnd();
    pos[i * 3 + 2] = Math.sin(a) * r;
    ph[i] = rnd();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

const MOTE_VERT = /* glsl */ `
attribute float aPh;
uniform vec3 uBase;
uniform float uTime;
uniform float uWidth;
uniform float uViewportH;
uniform float uTanHalfFov;
uniform vec2 uWind;
varying float vA;
void main() {
	// Each grain rises slowly through 70 m of column, drifting downwind, and wraps.
	float H = 70.0;
	float y = fract( position.y + uTime * ( 0.004 + 0.004 * aPh ) ) * H;
	float r = ( 1.0 + 6.0 * sqrt( y / 3000.0 ) ) * uWidth * 1.1;
	vec2 sway = uWind * sin( uTime * 0.3 + aPh * 20.0 ) * 0.4;
	vec3 wp = uBase + vec3( position.x * r + sway.x, y - 1.0, position.z * r + sway.y );
	vec4 mv = viewMatrix * vec4( wp, 1.0 );
	gl_Position = projectionMatrix * mv;
	float dist = -mv.z;
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	// Grains are tiny: a 2 px point whose energy falls with distance and height.
	gl_PointSize = 2.0;
	vA = ( 0.65 * exp( -y / 60.0 ) + 0.35 ) * smoothstep( 0.0, 0.06, fract( position.y + uTime * ( 0.004 + 0.004 * aPh ) ) )
		* ( 1.0 - smoothstep( 0.85, 1.0, fract( position.y + uTime * ( 0.004 + 0.004 * aPh ) ) ) )
		* clamp( 0.012 / px, 0.0, 1.0 ) * ( 0.6 + 0.4 * sin( uTime * 2.0 + aPh * 40.0 ) );
}
`;

const MOTE_FRAG = /* glsl */ `
uniform float uExposure;
uniform float uFade;
uniform float uNight;
varying float vA;
void main() {
	vec2 q = gl_PointCoord - 0.5;
	float g = exp( - dot( q, q ) * 18.0 );
	vec3 c = mix( vec3( 0.86, 1.0, 0.84 ), vec3( 0.5, 1.0, 0.85 ), uNight ) * g * vA * uFade * mix( 0.6, 1.4, uNight );
	gl_FragColor = vec4( c / max( uExposure, 0.05 ), 1.0 );
}
`;

/** @param {Record<string, {value: any}>} uniforms shared beam uniforms (time, view, exposure) */
export function createMoteMaterial(uniforms) {
  return new THREE.ShaderMaterial({
    name: 'sandwake-beacon-motes',
    uniforms: { ...uniforms, uBase: { value: new THREE.Vector3() }, uWidth: { value: 1 }, uFade: { value: 0 } },
    vertexShader: MOTE_VERT,
    fragmentShader: MOTE_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
}
