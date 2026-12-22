/**
 * The Caller's eyes and lashes (docs/specs/v2-face.md 3, 4): both eyeballs in one head-owned
 * mesh that turns in the vertex shader (no bones), a procedural iris seen through a refracting
 * cornea, the lids' shadow on the eyeball computed from the same margins the lids are built on,
 * a wet highlight; and lash cards that ride the lids when they blink.
 *
 * Geometry is built in rig rest space (metres) like the rest of the head; head.js skins it to
 * the head bone and feeds the uniforms every frame.
 */
import * as THREE from 'three';
import { HC } from './headSdf.js';
import { EYE, lidDir, marginBeta, marginPoint } from './headLids.js';
import { alphaAt } from './headCage.js';
import { browSurface } from './headSurface.js';
import { PAL } from './headTexture.js';
import { browLineY, browHalf, BROW_X } from './headBrow.js';

/** Eyeball resolution per level (rings from the pole, sectors round it). */
export const EYE_LEVELS = [
  { rings: 24, sectors: 64 },
  { rings: 10, sectors: 24 },
];
/** Lash cards per eye per level (upper, lower). */
export const LASH_LEVELS = [
  { upper: 78, lower: 30 },
  { upper: 20, lower: 0 },
];

const SCLERA_R = EYE.r;
const CORNEA_R = EYE.irisR + 0.4;
const BULGE = EYE.bulge;
const IR = EYE.irisR.toFixed(2);
/** The iris plane (mm from the eye's centre), 2.6 mm behind the clear cornea's apex. */
const IRIS_Z = (EYE.r + EYE.bulge - 2.6).toFixed(2);
const PSI_MAX = (105 * Math.PI) / 180;

/** Eye centre in rig rest space (metres) for side s. */
export function eyeCentreRig(s, out = new THREE.Vector3()) {
  return out.set(HC.x + (s * EYE.cx) / 1000, HC.y + EYE.cy / 1000, HC.z - EYE.cf / 1000);
}

/**
 * Both eyeballs: a sphere with the corneal bulge, pole along the rest gaze (+f), denser toward
 * the limbus. aEye is +1 for his right eye, -1 for his left.
 */
export function buildEyeGeometry(level) {
  const { rings, sectors } = EYE_LEVELS[level];
  const pos = [];
  const side = [];
  const ao = [];
  const idx = [];
  const psiC = Math.asin(CORNEA_R / SCLERA_R);
  for (const s of [1, -1]) {
    const base = pos.length / 3;
    const c = [s * EYE.cx, EYE.cy, EYE.cf];
    for (let i = 0; i <= rings; i++) {
      // Half the rings cover the cornea, the rest the sclera round to the back.
      const t = i / rings;
      const psi = t < 0.5 ? (t / 0.5) * psiC * 1.08 : psiC * 1.08 + ((t - 0.5) / 0.5) * (PSI_MAX - psiC * 1.08);
      const rho = SCLERA_R * Math.sin(psi);
      const R = SCLERA_R + (rho < CORNEA_R && psi < Math.PI / 2 ? BULGE * (1 - (rho / CORNEA_R) ** 2) ** 2 : 0);
      const n = i === 0 ? 1 : sectors;
      for (let k = 0; k < n; k++) {
        const phi = (k / sectors) * Math.PI * 2;
        const dx = Math.sin(psi) * Math.cos(phi);
        const dy = Math.sin(psi) * Math.sin(phi);
        const df = Math.cos(psi);
        pos.push(HC.x + (c[0] + dx * R) / 1000, HC.y + (c[1] + dy * R) / 1000, HC.z - (c[2] + df * R) / 1000);
        side.push(s);
        ao.push(psi < psiC ? 0.9 : 0.74);
      }
    }
    const ring = (i) => (i === 0 ? base : base + 1 + (i - 1) * sectors);
    for (let k = 0; k < sectors; k++) idx.push(base, ring(1) + ((k + 1) % sectors), ring(1) + k);
    for (let i = 1; i < rings; i++) {
      const a = ring(i);
      const b = ring(i + 1);
      for (let k = 0; k < sectors; k++) {
        const k2 = (k + 1) % sectors;
        idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEye', new THREE.Float32BufferAttribute(side, 1));
  g.setAttribute('aAO', new THREE.Float32BufferAttribute(ao, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Normals must point away from each centre; flip the winding if they do not.
  const P = g.attributes.position;
  const N = g.attributes.normal;
  const i0 = 1 + sectors * 3;
  const cr = eyeCentreRig(1);
  if ((P.getX(i0) - cr.x) * N.getX(i0) + (P.getY(i0) - cr.y) * N.getY(i0) + (P.getZ(i0) - cr.z) * N.getZ(i0) < 0) {
    const I = g.index.array;
    for (let i = 0; i < I.length; i += 3) {
      const k = I[i + 1];
      I[i + 1] = I[i + 2];
      I[i + 2] = k;
    }
    g.computeVertexNormals();
  }
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y, HC.z - 0.07), 0.08);
  return g;
}

/** Least-squares polynomial (degree 6) of the lid margins over t = 0..1 (GLSL lid shadow). */
export function marginPolys() {
  const out = new Float32Array(28);
  let o = 0;
  for (const s of [1, -1]) {
    for (const up of [true, false]) {
      const D = 7;
      const A = Array.from({ length: D }, () => new Float64Array(D + 1));
      for (let i = 0; i <= 96; i++) {
        const t = i / 96;
        const a = EYE.alphaM + (EYE.alphaL - EYE.alphaM) * t;
        const y = marginBeta(s, a, up);
        const pw = [];
        for (let k = 0; k < D; k++) pw.push(t ** k);
        for (let r = 0; r < D; r++) {
          for (let c = 0; c < D; c++) A[r][c] += pw[r] * pw[c];
          A[r][D] += pw[r] * y;
        }
      }
      // Gaussian elimination.
      for (let c = 0; c < D; c++) {
        let p = c;
        for (let r = c + 1; r < D; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
        [A[c], A[p]] = [A[p], A[c]];
        for (let r = 0; r < D; r++) {
          if (r === c) continue;
          const f = A[r][c] / A[c][c];
          for (let k = c; k <= D; k++) A[r][k] -= f * A[c][k];
        }
      }
      for (let k = 0; k < D; k++) out[o + k] = A[k][D] / A[k][k];
      o += D;
    }
  }
  return out;
}

const glslVec3 = (c) => `vec3( ${c[0].toFixed(4)}, ${c[1].toFixed(4)}, ${c[2].toFixed(4)} )`;
const HCV = `vec3( ${HC.x.toFixed(4)}, ${HC.y.toFixed(4)}, ${HC.z.toFixed(4)} )`;

/**
 * Lid motion in the vertex shader, shared by skin and lashes (spec 3, blink and squint): each
 * moving vertex turns about its eye centre along its own meridian. aLid = (signed weight,
 * fissure height at this alpha); uLidA = (upper share, lower share, upper extra radians, squint:
 * the cheek lifts under the eye with it).
 */
export const LID_VERTEX_GLSL = /* glsl */ `
attribute vec2 aLid;
uniform vec4 uLidA;
uniform vec2 uFaceIdle;
// The face at rest is never quite still (round 8): the brows drift up and down and the corners of
// the mouth tighten, both under a millimetre (uFaceIdle: brow, mouth, mm; headAnim.js).
vec3 faceIdle( vec3 p ) {
	vec3 q = ( p - ${HCV} ) * vec3( 1000.0, 1000.0, -1000.0 );
	float ax = abs( q.x );
	float sd = q.x >= 0.0 ? 1.15 : 0.85;
	float br = exp( - pow( ( ax - 29.0 ) / 21.0, 2.0 ) - pow( ( q.y - 17.0 ) / 8.5, 2.0 ) ) * smoothstep( 48.0, 70.0, q.z );
	float mo = exp( - pow( ( ax - 26.0 ) / 9.0, 2.0 ) - pow( ( q.y + 66.0 ) / 9.0, 2.0 ) ) * smoothstep( 58.0, 76.0, q.z );
	float ck = exp( - pow( ( ax - 35.0 ) / 15.0, 2.0 ) - pow( ( q.y + 23.0 ) / 8.0, 2.0 ) ) * smoothstep( 40.0, 62.0, q.z );
	return vec3( sign( q.x ) * 0.45 * mo * uFaceIdle.y, br * uFaceIdle.x * sd + mo * uFaceIdle.y / sd + 1.1 * ck * uLidA.w, - 0.5 * ck * uLidA.w ) * 0.001;
}
float lidTh;
vec3 lidK;
vec3 lidC;
void lidSetup( vec3 p ) {
	lidTh = 0.0;
	float w = aLid.x;
	if ( w == 0.0 ) return;
	lidTh = w > 0.0 ? - w * ( uLidA.x * aLid.y + uLidA.z ) : - w * uLidA.y * aLid.y;
	float s = p.x >= ${HC.x.toFixed(4)} ? 1.0 : -1.0;
	lidC = ${HCV} + vec3( s * ${(EYE.cx / 1000).toFixed(4)}, ${(EYE.cy / 1000).toFixed(4)}, ${(-EYE.cf / 1000).toFixed(4)} );
	vec3 q = p - lidC;
	vec2 hz = vec2( q.x, - q.z );
	float hl = length( hz );
	vec2 h = hl > 1e-7 ? hz / hl : vec2( 0.0, 1.0 );
	lidK = vec3( - h.y, 0.0, h.x );
}
vec3 lidTurn( vec3 v ) {
	// v in rig axes; turn in H axes (f = -z) about lidK by lidTh.
	vec3 q = vec3( v.x, v.y, - v.z );
	float cs = cos( lidTh );
	float sn = sin( lidTh );
	q = q * cs + cross( lidK, q ) * sn + lidK * dot( lidK, q ) * ( 1.0 - cs );
	return vec3( q.x, q.y, - q.z );
}
`;

/** Patch a material's vertex shader so aLid vertices follow the lids. */
export function patchLidVertex(sh, lidU) {
  sh.uniforms.uLidA = lidU.uLidA;
  sh.uniforms.uFaceIdle = lidU.uFaceIdle;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\n${LID_VERTEX_GLSL}`)
    .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n\tlidSetup( position );\n\tif ( lidTh != 0.0 ) objectNormal = lidTurn( objectNormal );')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tif ( lidTh != 0.0 ) transformed = lidC + lidTurn( transformed - lidC );\n\ttransformed += faceIdle( position );');
}

/**
 * The skin a blink stretches (between the margin and the fold) is drawn as plain lid skin: its few
 * millimetres of map, pulled over the eyeball, came out as streaks and dripping brow colour.
 */
export function patchLidSkin(sh) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying float vLidS;\nvarying float vLidW;')
    .replace('if ( lidTh != 0.0 ) objectNormal = lidTurn( objectNormal );', 'if ( lidTh != 0.0 ) objectNormal = lidTurn( objectNormal );\n\tvLidW = aLid.x;\n\tvLidS = smoothstep( 0.0, 0.3, aLid.x ) * smoothstep( 0.12, 0.6, uLidA.x );\n\t// (It lies on the ball, a little clear of it, lit as a ball is and not as the inside of a fold.)\n\tif ( vLidS > 0.0 ) objectNormal = normalize( mix( objectNormal, normalize( lidTurn( position - lidC ) ), 0.7 * vLidS ) );')
    .replace('#include <project_vertex>', `if ( vLidS > 0.0 ) {\n\t\tvec3 lq = position - lidC;\n\t\ttransformed += normalize( lidTurn( lq ) ) * max( 0.0, ${((EYE.lidR + 0.5) / 1000).toFixed(5)} - length( lq ) ) * vLidS;\n\t\tvAO = mix( vAO, 0.92, 0.8 * vLidS );\n\t}\n#include <project_vertex>`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying float vLidS;\nvarying float vLidW;')
    .replace('#include <color_fragment>', `#include <color_fragment>\n\tdiffuseColor.rgb = mix( diffuseColor.rgb, ${glslVec3(PAL.lid.map((v, i) => 0.6 * v + 0.4 * PAL.ref[i]))}, 0.72 * vLidS );\n\t// (Round 12: shut, the lid keeps its dark edge at the lashes and a soft shade in its fold.)\n\tdiffuseColor.rgb *= 1.0 - vLidS * ( 0.62 * smoothstep( 0.9, 1.0, vLidW ) + 0.2 * smoothstep( 0.1, 0.3, vLidW ) * ( 1.0 - smoothstep( 0.35, 0.65, vLidW ) ) );`)
    .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * ( 1.0 - 0.9 * vLidS );'))
    .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * ( 1.0 - 0.9 * vLidS );');
}

const EYE_VERT = /* glsl */ `
attribute float aEye;
uniform vec4 uGazeQ[ 2 ];
uniform vec3 uEyeC[ 2 ];
uniform vec3 uCamRig;
varying vec3 vEL;
varying vec3 vEV;
varying vec3 vEH;
varying float vSide;
vec3 eqRot( vec4 q, vec3 v ) { return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v ); }
`;

const EYE_FRAG = /* glsl */ `
varying vec3 vEL;
varying vec3 vEV;
varying vec3 vEH;
varying float vSide;
uniform float uPupil;
uniform vec4 uLidA;
uniform float uMP[ 28 ];
float eHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float eNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( eHash( i ), eHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( eHash( i + vec2( 0.0, 1.0 ) ), eHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float ePoly( int o, float t ) {
	float r = 0.0;
	for ( int i = 6; i >= 0; i -- ) r = r * t + uMP[ o + i ];
	return r;
}
vec3 eyeAlbedo( out float cornea, out float shade, out float tear ) {
	vec3 P = vEL;
	float rhoP = length( P.xy );
	cornea = ( 1.0 - smoothstep( ${IR}, ${(EYE.irisR + 0.6).toFixed(2)}, rhoP ) ) * step( 0.0, P.z );
	vec2 uvI = P.xy;
#ifdef EYE_REFRACT
	if ( cornea > 0.0 ) {
		// The iris lies 2.2 mm behind the clear cornea: look it up where the refracted view ray
		// meets the iris plane, so side views show it recede under the dome.
		vec3 n = normalize( P - vec3( 0.0, 0.0, 6.0 ) );
		vec3 V = normalize( vEV );
		vec3 T = refract( - V, n, 1.0 / 1.376 );
		if ( T.z < -0.05 ) {
			vec3 Q = P + T * ( ( ${IRIS_Z} - P.z ) / T.z );
			vec2 d = Q.xy - P.xy;
			float dl = length( d );
			uvI = P.xy + ( dl > 2.5 ? d * ( 2.5 / dl ) : d ) * cornea;
		}
	}
#endif
	float r = length( uvI ) / ${IR};
	vec2 dir = uvI / max( length( uvI ), 1e-4 );
	float rp = clamp( uPupil / ${IR}, 0.15, 0.7 );
	// Iris: fibres that stretch with the pupil, collarette, crypts, a soft dark limbus.
	float rr = clamp( ( r - rp ) / ( 1.0 - rp ), 0.0, 1.0 );
	float fib = eNoise( dir * 34.0 + vec2( rr * 0.9, 0.0 ) ) * 0.6 + eNoise( dir * 17.0 + vec2( rr * 3.0, 1.7 ) ) * 0.4;
	vec3 iris = mix( ${glslVec3(PAL.irisMid)}, ${glslVec3(PAL.irisOuter)}, smoothstep( 0.45, 1.0, rr ) );
	float collar = exp( - pow( ( rr - 0.3 - 0.05 * ( eNoise( dir * 12.0 ) - 0.5 ) ) / 0.08, 2.0 ) );
	iris = mix( iris, ${glslVec3(PAL.irisCollar)}, 0.55 * collar );
	float crypt = smoothstep( 0.7, 0.9, eNoise( dir * 22.0 + 1.3 ) ) * smoothstep( 0.32, 0.4, rr ) * ( 1.0 - smoothstep( 0.55, 0.65, rr ) );
	iris = mix( iris, ${glslVec3(PAL.irisOuter)}, 0.6 * crypt );
	iris *= 0.6 + 0.62 * fib;
	// Radial fibres: fine streaks from the pupil to the rim.
	float rad = eNoise( vec2( atan( dir.y, dir.x ) * 38.0, rr * 2.0 ) );
	iris *= 0.78 + 0.42 * rad;
	if ( vSide > 0.0 ) {
		float ph = atan( dir.y, dir.x );
		float f1 = exp( - pow( ( ph - 2.1 ) / 0.12, 2.0 ) - pow( ( rr - 0.65 ) / 0.07, 2.0 ) );
		float f2 = exp( - pow( ( ph + 1.68 ) / 0.09, 2.0 ) - pow( ( rr - 0.5 ) / 0.06, 2.0 ) );
		iris = mix( iris, ${glslVec3(PAL.limbus)}, 0.6 * max( f1, f2 ) );
	}
	iris = mix( iris, ${glslVec3(PAL.limbus)}, 0.85 * smoothstep( 0.72, 1.0, r ) );
	// (v3: a real iris is a dark thing in a shaded socket; this one glowed.)
	iris *= 0.95;
	// The iris is a shallow bowl: the lid shades its top, the light gathers low.
	iris *= 0.74 + 0.42 * smoothstep( 0.55, -0.75, dir.y * rr );
	iris = mix( iris, ${glslVec3(PAL.pupil)}, 1.0 - smoothstep( rp - 0.03, rp + 0.03, r ) );
	// Sclera: not white; warmer and darker toward the corners, fine veins from the corners only.
	vec3 d = normalize( P );
	float rS = length( P.xy ) / ${IR};
	float side = abs( d.x ) / max( length( d.xy ), 1e-4 );
	vec3 scl = ${glslVec3(PAL.sclera)} * 0.5;
	scl = mix( scl, ${glslVec3(PAL.scleraCorner)} * 0.6, 0.9 * smoothstep( 1.1, 1.9, rS ) * ( 0.35 + 0.65 * side ) );
	float vein = exp( - pow( ( eNoise( d.xy * 9.0 + vec2( rS * 2.5, vSide * 3.0 ) ) - 0.5 ) / 0.035, 2.0 ) ) * smoothstep( 1.3, 1.8, rS ) * side;
	scl = mix( scl, vec3( 0.39, 0.12, 0.09 ), 0.3 * vein );
	float onIris = ( 1.0 - smoothstep( 0.9, 1.13, r ) ) * step( 0.0, P.z );
	vec3 col = mix( scl, iris, onIris );
	// The lids' shadow on the eyeball, from the margins the lids are built on (moving with the
	// blink and squint).
	vec3 q = vEH;
	float co = ${Math.cos(EYE.out).toFixed(6)};
	float so = ${Math.sin(EYE.out).toFixed(6)};
	float s = vSide;
	float fz = q.x * s * so + q.z * co;
	float ox = q.x * s * co - q.z * so;
	float al = atan( ox, fz );
	float be = atan( q.y, length( vec2( ox, fz ) ) );
	float t = clamp( ( al - ${EYE.alphaM.toFixed(4)} ) / ${(EYE.alphaL - EYE.alphaM).toFixed(4)}, 0.0, 1.0 );
	int o = s > 0.0 ? 0 : 14;
	float up = ePoly( o, t );
	float lo = ePoly( o + 7, t );
	float gap = max( up - lo, 0.0 );
	float upE = up - uLidA.x * gap - uLidA.z;
	float loE = lo + uLidA.y * gap;
	float du = ( upE - be ) * ${EYE.r.toFixed(1)};
	float dl = ( be - loE ) * ${EYE.r.toFixed(1)};
	// In a blink the clear front of the ball stood through the lid as a black dot: under it, no ball.
	if ( uLidA.x > 0.4 && ( du < - 1.2 || dl < - 1.2 ) ) discard;
	tear = smoothstep( 0.1, 0.3, dl ) * ( 1.0 - smoothstep( 0.3, 0.75, dl ) );
	shade = ( 0.2 + 0.8 * smoothstep( -0.2, 5.4, du ) ) * ( 0.72 + 0.28 * smoothstep( 0.0, 1.5, dl ) );
	// The white turns into shade toward both corners (a ball in its socket, not a flat sticker).
	shade *= 0.55 + 0.45 * smoothstep( 0.0, 0.62, min( al - ${(EYE.alphaM + 0.16).toFixed(4)}, ${EYE.alphaL.toFixed(4)} - al ) );
	// The pink corner: whatever shows of the ball there is flesh, not white, and it stands forward
	// into the light (round 8: a dark slit there made the eyes look small and far apart).
	float car = 1.0 - smoothstep( ${(EYE.alphaM + 0.18).toFixed(4)}, ${(EYE.alphaM + 0.36).toFixed(4)}, al );
	col = mix( col, ${glslVec3(PAL.caruncle)}, 0.85 * car );
	shade = mix( shade, 0.68, car );
	shade *= mix( 0.35, 1.0, smoothstep( -0.4, 0.2, du ) ) * mix( 0.85, 1.0, smoothstep( -0.4, 0.2, dl ) );
	return col;
}
`;

/**
 * Eyeball material: the rider's lighting (riderShader) plus the eye patch.
 * @param {{ env: THREE.Texture, riderShader: Function, shared: object, lidU: object, eyeU: object, tier: () => { refract: boolean, low: boolean } }} o tier: read at every compile
 */
export function createEyeMaterial(o) {
  const mat = new THREE.MeshPhysicalMaterial({
    name: 'caller-eyeball',
    color: 0xffffff,
    roughness: 0.1,
    metalness: 0,
    ior: 1.376,
    envMap: o.env,
    envMapIntensity: 0.7,
  });
  o.riderShader(mat, o.shared, { key: 'eyeball' });
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    Object.assign(sh.uniforms, o.eyeU);
    sh.uniforms.uLidA = o.lidU.uLidA;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${EYE_VERT}`)
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
	vec3 eyeC = aEye > 0.0 ? uEyeC[ 0 ] : uEyeC[ 1 ];
	vec4 gq = aEye > 0.0 ? uGazeQ[ 0 ] : uGazeQ[ 1 ];
	objectNormal = eqRot( gq, objectNormal );`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
	{
		vec3 lp = position - eyeC;
		vEL = vec3( lp.x, lp.y, - lp.z ) * 1000.0;
		vec3 rp = eqRot( gq, lp );
		transformed = eyeC + rp;
		vEH = vec3( rp.x, rp.y, - rp.z ) * 1000.0;
		vec3 cl = eqRot( vec4( - gq.xyz, gq.w ), uCamRig - eyeC );
		vEV = vec3( cl.x, cl.y, - cl.z ) * 1000.0 - vEL;
		vSide = aEye;
	}`,
      );
    let fs = sh.fragmentShader.replace('#include <common>', `#include <common>\n${o.tier().refract ? '#define EYE_REFRACT\n' : ''}${EYE_FRAG}`);
    fs = fs
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tfloat eCornea;\n\tfloat eShade;\n\tfloat eTear;\n\tdiffuseColor.rgb = eyeAlbedo( eCornea, eShade, eTear );\n\tdiffuseColor.rgb *= eShade;\n\t// In the shade and at night the eye is never lighter than the skin round it (from face A).\n\tdiffuseColor.rgb *= mix( 0.3, 1.0, clamp( dot( uCBounce, vec3( 0.3, 0.59, 0.11 ) ) * 4.0, 0.0, 1.0 ) );\n\t// Round 6: at the game camera and beyond the white dims (a 4 px eye read as two pale dots); the\n\t// iris loses its blue there too.\n\tfloat eFar = smoothstep( 1.8, 6.0, length( vViewPosition ) );\n\tdiffuseColor.rgb *= mix( 1.0, 0.5 + 0.3 * eCornea, eFar );\n\tdiffuseColor.rgb = mix( diffuseColor.rgb, vec3( dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) ) ) * vec3( 1.04, 1.0, 0.86 ), 0.6 * eFar );')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( 0.24, 0.075, eCornea );')
      // The wet surface keeps its highlight under the lid shadow, but no sky glow at the rim.
      .replace(
        '#include <aomap_fragment>',
        // Round 3: a catchlight in every light: a small soft window of sky, high on the key side
        // (view space), on the cornea only and under the lid shadow, weaker than the sun's.
        `#include <aomap_fragment>
	// (Far off the sky's glow on the cornea turned the whole eye blue.)
	reflectedLight.indirectSpecular *= mix( 0.35, 1.0, eShade ) * mix( 1.0, 0.3, eFar );
	{
		// Round 8: against the sun the eyes lie in the face's own shadow with the skin round them (lit
		// by the open sky alone they shone out of it).
		float eLit = dot( reflectedLight.directDiffuse, vec3( 0.3, 0.59, 0.11 ) ) / ( dot( diffuseColor.rgb * gCSun, vec3( 0.3, 0.59, 0.11 ) ) * 0.32 + 1e-4 );
		float eDim = mix( 0.62, 1.0, smoothstep( 0.0, 0.35, eLit ) );
		reflectedLight.indirectDiffuse *= eDim;
		reflectedLight.indirectSpecular *= eDim;
	}
	reflectedLight.indirectSpecular *= mix( 0.4, 1.0, clamp( dot( uCBounce, vec3( 0.3, 0.59, 0.11 ) ) * 4.0, 0.0, 1.0 ) );
	{
		vec3 cR = reflect( - geometryViewDir, normal );
		float cK = dot( cR, normalize( vec3( -0.46, 0.56, 0.69 ) ) ) + 0.009 * ( eNoise( cR.xy * 11.0 + 3.0 ) - 0.5 );
		float cS = 2.6 * smoothstep( 0.98, 0.993, cK ) + 0.3 * smoothstep( 0.93, 0.984, cK );
		cS += 0.07 * smoothstep( 0.93, 0.985, dot( cR, normalize( vec3( 0.42, -0.36, 0.83 ) ) ) );
		float cH = 0.08 * smoothstep( 0.0, 0.25, cR.y ) * ( 1.0 - smoothstep( 0.25, 0.6, cR.y ) );
		// Round 5: the catchlight is a reflection of the sky, so it dims with it (no glow at night).
		float cSky = clamp( dot( uCSky, vec3( 0.3, 0.59, 0.11 ) ) * 3.0, 0.0, 1.0 ) * ( 1.0 - 0.7 * eFar );
		reflectedLight.indirectSpecular += vec3( 0.95, 0.97, 1.0 ) * eCornea * smoothstep( 0.3, 0.8, eShade ) * ( 0.35 * cS + cH ) * cSky;
		reflectedLight.indirectSpecular += vec3( 0.9, 0.93, 1.0 ) * 0.22 * eTear * cSky * smoothstep( -0.2, 0.5, cR.y );
	}`,
      );
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `caller-eyeball-${o.tier().refract ? 'r' : 'n'}`;
  return mat;
}

/**
 * Lash cards for a level (H mm in, rig metres out): rooted on the lid margin, they leave it forward
 * and a little down, then sweep up; longest over the outer half. The lower ones are short and fine.
 */
export function buildLashGeometry(level) {
  const L = LASH_LEVELS[level];
  const pos = [];
  const nrm = [];
  const uv = [];
  const lid = [];
  const seed = [];
  const ao = [];
  const idx = [];
  const g = [0, 0, 0];
  const p0 = [0, 0, 0];
  const p1 = [0, 0, 0];
  const SEG = 4;
  let cardN = 0;
  const card = (s, t, up) => {
    const a = alphaAt(t);
    marginPoint(s, a, up, p0);
    marginPoint(s, a + 0.02, up, p1);
    lidDir(s, a, marginBeta(s, a, up), g);
    // Tangent along the margin (toward the outer corner).
    let tx = p1[0] - p0[0];
    let ty = p1[1] - p0[1];
    let tf = p1[2] - p0[2];
    const tl = Math.hypot(tx, ty, tf) || 1;
    tx /= tl;
    ty /= tl;
    tf /= tl;
    const sd = Math.abs(Math.sin(++cardN * 12.9898 + s * 78.233) * 43758.5453) % 1;
    const outer = Math.exp(-(((t - 0.72) / 0.3) ** 2));
    const len = (up ? 3.6 + 2.0 * outer - 1.4 * (1 - Math.min(1, t / 0.25)) : 1.7 + 0.8 * outer) * (0.6 + 0.55 * sd);
    // (Clumped by threes, each clump its own way.)
    const cl = Math.sin(Math.floor(cardN / 3) * 7.7 + s) * 11 + (sd - 0.5) * 10;
    const fan = (up ? -14 + 58 * t + cl : -8 + 34 * t + cl) * (Math.PI / 180);
    let dx = g[0] * 0.75 + tx * Math.sin(fan);
    let dy = up ? -0.34 : -0.55;
    let df = g[2] * 0.75 + (up ? 0.55 : 0.3) + tf * Math.sin(fan);
    const dl = Math.hypot(dx, dy, df) || 1;
    dx /= dl;
    dy /= dl;
    df /= dl;
    const w = up ? 1.7 : 1.3;
    const span = Math.max(0, marginBeta(s, a, true) - marginBeta(s, a, false));
    const base = pos.length / 3;
    for (let i = 0; i <= SEG; i++) {
      const u = i / SEG;
      const curl = up ? 0.66 * u * u : -0.12 * u * u;
      const cx = p0[0] + dx * u * len;
      const cy = p0[1] + (up ? 0.1 : -0.1) + (dy * u + curl) * len;
      const cf = p0[2] - 0.15 + (df * u - (up ? 0.12 * u * u : 0)) * len;
      for (const e of [-0.5, 0.5]) {
        pos.push(HC.x + (cx + tx * e * w) / 1000, HC.y + (cy + ty * e * w) / 1000, HC.z - (cf + tf * e * w) / 1000);
        nrm.push(g[0], g[1] * 0.5 + (up ? 0.5 : -0.2), -g[2]);
        uv.push(e + 0.5, u);
        lid.push(up ? 1 : -1, span);
        seed.push(up ? sd : sd + 10);
        ao.push(0.6 + 0.3 * u);
      }
      if (i > 0) {
        const a0 = base + (i - 1) * 2;
        idx.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
      }
    }
  };
  for (const s of [1, -1]) {
    for (let i = 0; i < L.upper; i++) card(s, 0.1 + (0.88 * (i + 0.5)) / L.upper, true);
    for (let i = 0; i < L.lower; i++) card(s, 0.2 + (0.74 * (i + 0.5)) / L.lower, false);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aLid', new THREE.Float32BufferAttribute(lid, 2));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  geo.setAttribute('aAO', new THREE.Float32BufferAttribute(ao, 1));
  geo.setIndex(idx);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y, HC.z - 0.08), 0.08);
  return geo;
}

/** Lash material: dark, soft-edged strands drawn in the card, riding the lids. */
export function createLashMaterial(o) {
  const brow = !!o.brow;
  const mat = new THREE.MeshStandardMaterial({
    name: brow ? 'caller-brow' : 'caller-lash',
    // Round 4: brows as dark as the hair's roots.
    // Round 6: the hair's dark brown (they read black, darker than the hair).
    color: new THREE.Color().setRGB(...(brow ? PAL.brow.map((v, i) => v * 0.5 + PAL.hairMid[i] * 0.4) : PAL.lash)),
    roughness: brow ? 0.6 : 0.5,
    metalness: 0,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  o.riderShader(mat, o.shared, { key: 'lash' });
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    patchLidVertex(sh, o.lidU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSeed;\nvarying float vSeed;\nvarying vec2 vLUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvSeed = aSeed;\n\tvLUv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vSeed;
varying vec2 vLUv;
float lashAlpha( vec2 uv, float seed ) {
	float a = 0.0;
	// Derivatives outside the loop (a gradient inside divergent flow stalls some compilers).
	float fw = fwidth( uv.x ) + 1e-4;
	for ( int i = 0; i < 4; i ++ ) {
		float fi = float( i );
		if ( seed > 15.0 && i == 3 ) break;
		float cx = ( fi + 0.5 ) / ( seed > 15.0 ? 3.0 : 4.0 ) + ( fract( sin( seed * 13.1 + fi * 7.3 ) * 437.5 ) - 0.5 ) * 0.16;
		float len = 0.72 + 0.28 * fract( sin( seed * 3.7 + fi * 1.9 ) * 921.1 );
		float v = uv.y / len;
		if ( v > 1.0 ) continue;
		cx += ( fract( sin( seed + fi * 2.1 ) * 91.7 ) - 0.5 ) * 0.25 * v * v;
		float w = ( seed > 15.0 ? 0.052 : seed > 5.0 ? 0.055 : 0.095 ) * ( 1.0 - 0.88 * v );
		// A strand thinner than a pixel widens to one pixel and fades by the same share, so
		// distant lashes and brows read as a soft tone, never as dots.
		float we = max( w, fw );
		float cov = w / we;
		a = max( a, cov * clamp( ( we * 0.5 + fw * 0.5 - abs( uv.x - cx ) ) / fw, 0.0, 1.0 ) );
	}
	// Brow hairs fade in at the root and out at the tip, each a little lighter or darker.
	return a * ( seed > 15.0 ? ( 0.62 + 0.3 * fract( seed * 7.13 ) ) * smoothstep( 0.0, 0.12, uv.y ) * ( 1.0 - 0.6 * smoothstep( 0.6, 1.0, uv.y ) ) : seed > 5.0 ? 0.4 : 0.8 );
}`,
      )
      .replace('#include <alphatest_fragment>', '\tdiffuseColor.a = lashAlpha( vLUv, vSeed );\n\tif ( diffuseColor.a < 0.004 ) discard;\n#include <alphatest_fragment>');
  };
  mat.customProgramCacheKey = () => (brow ? 'caller-brow' : 'caller-lash');
  return mat;
}

/** Brow cards per brow per level (spec 6, brows as cards). */
export const BROW_LEVELS = [400, 165];

/** Brow hair cards: lying 15 degrees off the skin along the growth field. */
export function buildBrowGeometry(level) {
  const N = BROW_LEVELS[level];
  const pos = [];
  const nrm = [];
  const uv = [];
  const lid = [];
  const seed = [];
  const ao = [];
  const idx = [];
  const g = [0, 0, 0];
  const p = [0, 0, 0];
  const sf = [0, 0, 0, 0];
  let k = 0;
  const rnd = () => {
    k++;
    const v = Math.sin(k * 91.345 + 7.13) * 43758.5453;
    return v - Math.floor(v);
  };
  for (const s of [1, -1]) {
    for (let i = 0; i < N; i++) {
      // Spread along the brow, across its height; the edges and the inner end thin out.
      const u = (i + rnd()) / N;
      const t = u ** 1.05;
      const ax = BROW_X[0] + (BROW_X[1] - BROW_X[0]) * t;
      // (v3: thickest on the centre line and thinning to both edges, so the brow has no outline.)
      const across = (rnd() + rnd() - 1) * 1.22;
      const keep = rnd();
      if (keep > 0.16 + 0.84 * Math.min(1, t / 0.24) || (Math.abs(across) > 0.65 && keep > 0.55) || keep > 1.75 - t) continue; // (the tail thins to single hairs)
      p[0] = s * ax;
      p[1] = browLineY(ax, s) + across * browHalf(ax, s) - 0.5;
      if (!browSurface(p[0], p[1], sf)) continue;
      p[2] = sf[0];
      g[0] = sf[1];
      g[1] = sf[2];
      g[2] = sf[3];
      // Growth: up and out at the head, out along the body, out and a little down at the tail;
      // hairs above the centre line lean down, below it lean up (they converge on the line).
      // Round 5: the head's hairs rise less steeply (a level, calm brow, not a worried one).
      const ang = 1.05 * (1 - t) ** 3 + 0.12 - 0.36 * t * t + (across > 0 ? -0.1 : 0.14) * Math.min(1, t * 2.5) + (rnd() - 0.5) * 0.34;
      let dx = s * Math.cos(ang);
      let dy = Math.sin(ang);
      let df = 0;
      // Into the tangent plane, then 15 degrees off it.
      const dn = dx * g[0] + dy * g[1] + df * g[2];
      dx -= dn * g[0];
      dy -= dn * g[1];
      df -= dn * g[2];
      let l = Math.hypot(dx, dy, df) || 1;
      const lift = 0.2;
      dx = dx / l + g[0] * lift;
      dy = dy / l + g[1] * lift;
      df = df / l + g[2] * lift;
      l = Math.hypot(dx, dy, df);
      dx /= l;
      dy /= l;
      df /= l;
      // Across the card: normal x direction.
      let wx = g[1] * df - g[2] * dy;
      let wy = g[2] * dx - g[0] * df;
      let wf = g[0] * dy - g[1] * dx;
      l = Math.hypot(wx, wy, wf) || 1;
      wx /= l;
      wy /= l;
      wf /= l;
      const len = 5.4 + 3.6 * rnd() - 1.8 * t - 1.6 * Math.max(0, 1 - t / 0.12);
      // (Round 9: the far level has two fifths of the cards, each wider by as much: the same weight of brow.)
      const w = level ? 3.6 : 1.9;
      const sd = 20 + rnd();
      const base = pos.length / 3;
      for (let j = 0; j <= 2; j++) {
        const v = j / 2;
        // Lying close to the skin, bending back toward it at the tip.
        const bend = -0.6 * v * v;
        const cx = p[0] + g[0] * 0.15 + (dx * v + g[0] * bend * 0.3) * len;
        const cy = p[1] + g[1] * 0.15 + (dy * v + g[1] * bend * 0.3) * len;
        const cf = p[2] + g[2] * 0.15 + (df * v + g[2] * bend * 0.3) * len;
        for (const e of [-0.5, 0.5]) {
          pos.push(HC.x + (cx + wx * e * w) / 1000, HC.y + (cy + wy * e * w) / 1000, HC.z - (cf + wf * e * w) / 1000);
          nrm.push(g[0], g[1], -g[2]);
          uv.push(e + 0.5, v);
          lid.push(0, 0);
          seed.push(sd);
          ao.push(0.75 + 0.25 * v);
        }
        if (j > 0) {
          const a0 = base + (j - 1) * 2;
          idx.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aLid', new THREE.Float32BufferAttribute(lid, 2));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  geo.setAttribute('aAO', new THREE.Float32BufferAttribute(ao, 1));
  geo.setIndex(idx);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y + 0.02, HC.z - 0.08), 0.08);
  return geo;
}
