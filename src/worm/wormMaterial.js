/**
 * Waker hide: GPU-baked procedural mask textures, the spine-deform shader chunk shared by
 * every Waker part, and all Waker materials with matching shadow-depth materials
 * (WP1 spec sections 2.1, 3).
 *
 * Every Waker vertex is authored in spine space `q = (lateral, dorsal, s)` and bent in the
 * vertex shader by `tSpine` (91 x 3 RGBA float texels, see wormMesh.js). One uniforms object
 * is shared by every material so `wormSystem` drives the whole creature through it.
 *
 * Frame convention: the spine texture stores forward `f` (toward the snout) and an up hint.
 * The shader derives `r = cross(f, up)` (the animal's right) and `u = cross(r, f)`, and maps
 * spine space `(x, y, +s)` to `(r, u, -f)`: a proper rotation, so authored winding and normals
 * survive the bend.
 * @module worm/wormMaterial
 */
import * as THREE from 'three';

/** Number of spine nodes and their spacing (WP1 2.1). */
export const SPINE_NODES = 91;
export const SPINE_DS = 160 / 90;

/** Hide bake sizes per quality preset (WP1 3.1). */
export const BAKE_SIZE = { low: 512, medium: 1024, high: 2048, ultra: 2048 };

/** Plate parallax steps per preset: none on Low, one offset step on Medium, POM above. */
export const POM_STEPS = { low: 0, medium: 1, high: 12, ultra: 16 };

/**
 * Resolve the quality preset name with a safe default.
 * @param {{preset?: string, name?: string}|null|undefined} q
 * @returns {'low'|'medium'|'high'|'ultra'}
 */
export function presetOf(q) {
  const n = (q && (q.preset || q.name)) || 'medium';
  return /** @type {any} */ (n in BAKE_SIZE ? n : 'medium');
}

/**
 * Sign that maps the spec `uHeadYaw` (positive = toward spec +r = cross(up, f)) onto this
 * file's spine-space x axis, which runs along cross(f, up).
 */
export const HEAD_YAW_SIGN = -1;

/**
 * JS twin of the shader's head-yaw offset: lateral spine-space x added at arc s.
 * World offset = x * cross(f, up).
 * @param {number} s arc length behind the snout
 * @param {number} yaw uHeadYaw (spec convention)
 */
export function headYawLateral(s, yaw) {
  if (s >= 11) return 0;
  const t = Math.min(1, Math.max(0, (11 - s) / 11));
  return HEAD_YAW_SIGN * yaw * (11 - s) * t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------------------
// Spine deformation (GLSL). Shared by colour and depth materials.
// ---------------------------------------------------------------------------------------

const SPINE_GLSL = /* glsl */ `
uniform highp sampler2D tSpine;
uniform float uDS;
uniform float uTime;
uniform float uJaw;
uniform float uJawLow;
uniform float uHeadYaw;
uniform float uSail;
uniform float uSpeed01;
struct WkFrame { vec3 p; vec3 f; vec3 u; vec3 r; float rad; float sandY; float em; };
WkFrame wkSpineAt( float s ) {
	float x = clamp( s / uDS, 0.0, 89.999 );
	int i = int( x ); float k = x - float( i );
	vec4 a0 = texelFetch( tSpine, ivec2( i, 0 ), 0 ), a1 = texelFetch( tSpine, ivec2( i + 1, 0 ), 0 );
	vec4 b0 = texelFetch( tSpine, ivec2( i, 1 ), 0 ), b1 = texelFetch( tSpine, ivec2( i + 1, 1 ), 0 );
	vec4 c0 = texelFetch( tSpine, ivec2( i, 2 ), 0 ), c1 = texelFetch( tSpine, ivec2( i + 1, 2 ), 0 );
	WkFrame fr;
	fr.p = mix( a0.xyz, a1.xyz, k ); fr.rad = mix( a0.w, a1.w, k );
	fr.f = normalize( mix( b0.xyz, b1.xyz, k ) ); fr.sandY = mix( b0.w, b1.w, k );
	fr.r = normalize( cross( fr.f, mix( c0.xyz, c1.xyz, k ) ) );
	fr.u = cross( fr.r, fr.f );
	fr.em = mix( c0.w, c1.w, k );
	return fr;
}
// Spine space -> object space. Past either end the body continues straight along f.
vec3 wkBend( vec3 q, WkFrame fr ) {
	float sc = clamp( q.z, 0.0, 160.0 );
	return fr.p + fr.r * q.x + fr.u * q.y - fr.f * ( q.z - sc );
}
vec3 wkBendN( vec3 n, WkFrame fr ) { return normalize( fr.r * n.x + fr.u * n.y - fr.f * n.z ); }
float wkSmooth( float x ) { x = clamp( x, 0.0, 1.0 ); return x * x * ( 3.0 - 2.0 * x ); }
// Rest radius profile (WP1 1, bodyRadius): rigid parts are authored against it.
float wkRestR( float s ) {
	if ( s < 11.0 ) return 3.2 + 2.4 * wkSmooth( s / 11.0 );
	if ( s < 30.0 ) return 5.6 + 0.4 * wkSmooth( ( s - 11.0 ) / 19.0 );
	if ( s < 85.0 ) return 6.0;
	return 1.2 + 4.8 * ( 1.0 - pow( min( 1.0, ( s - 85.0 ) / 75.0 ), 1.6 ) );
}
// The head looks into the turn before the body follows (WP1 2.3). uHeadYaw keeps its spec
// meaning: positive turns the head toward spec +r = cross(up, f), which is -x in this spine
// space (x runs along cross(f, up)). See headYawLateral() for the JS twin.
float wkHeadYaw( float s ) { return s < 11.0 ? ${HEAD_YAW_SIGN.toFixed(1)} * uHeadYaw * ( 11.0 - s ) * smoothstep( 11.0, 0.0, s ) : 0.0; }
vec3 wkRodrigues( vec3 v, vec3 k, float a ) {
	float c = cos( a ), s = sin( a );
	return v * c + cross( k, v ) * s + k * dot( k, v ) * ( 1.0 - c );
}
varying vec3 vWkPos;
varying vec3 vWkN;
varying vec3 vWkT;
varying vec3 vWkB;
varying vec2 vWkUV;
varying vec2 vWkM;
varying float vWkS;
varying float vWkSandY;
varying vec4 vWkVar;
varying vec2 vWkDim;
`;

/** Per-kind attribute declarations and `wkDeform(out pos, out normal)` bodies. */
const DEFORM = {
  // Overlapping keratin plates: InstancedBufferGeometry, position = (u - 0.5, lift units, v).
  plate: /* glsl */ `
attribute float aRing;
attribute float aTheta;
attribute vec4 aDim;
attribute vec3 aVar;
void wkDeform( out vec3 P, out vec3 N ) {
	float s = aRing + position.z * aDim.x;
	WkFrame fr = wkSpineAt( s );
	// Front tapers a little so the leading edge tucks under the ring ahead.
	float th = aTheta + position.x * aDim.y * ( 0.86 + 0.14 * clamp( position.z, 0.0, 1.0 ) );
	// aDim.w: shingle layer. Upper-layer plates ride over both neighbours in the ring.
	float rd = fr.rad + ( position.y + aDim.w ) * aDim.z;
	vec3 q = vec3( sin( th ) * rd * 1.06 + wkHeadYaw( s ), cos( th ) * rd * 0.94, s );
	vec3 eA = normalize( vec3( cos( th ) * 1.06, - sin( th ) * 0.94, 0.0 ) );
	vec3 eR = normalize( vec3( sin( th ) / 1.06, cos( th ) / 0.94, 0.0 ) );
	// Normals through the inverse metric of the plate's anisotropic scale.
	vec3 nl = vec3( normal.x / max( aDim.y * rd, 0.05 ), normal.y / max( aDim.z, 0.05 ), normal.z / aDim.x );
	P = wkBend( q, fr );
	N = wkBendN( nl.x * eA + nl.y * eR + vec3( 0.0, 0.0, nl.z ), fr );
	vWkT = wkBendN( eA, fr );
	vWkB = wkBendN( vec3( 0.0, 0.0, 1.0 ), fr );
	// Face class: 0 top, 1 underside strip, 2 skirt (own tileable strip UVs, not remapped
	// plate UVs).
	float wkSkirt = 1.0 - step( 0.3, abs( normal.y ) );
	float wkUnder = step( normal.y, - 0.7 );
	float wkWide = aDim.y * rd;
	vWkUV = vec2( position.x + 0.5, position.z );
	if ( wkSkirt > 0.5 ) vWkUV = vec2( ( position.x + 0.5 ) * wkWide / 5.0 + position.z * aDim.x / 5.0, position.y * aDim.z / 5.0 + aVar.z );
	vWkM = vec2( ( position.x + 0.5 ) * wkWide, position.z * aDim.x + position.y * aDim.z * wkSkirt );
	vWkDim = vec2( wkWide, aDim.x );
	vWkS = s;
	vWkSandY = fr.sandY;
	vWkVar = vec4( aVar, wkUnder + 2.0 * wkSkirt );
}
`,
  // Tubes (the glowing core): position = (theta, radius factor, s); normal in the local
  // (across, radial, along) frame.
  tube: /* glsl */ `
attribute vec2 aEmit;
void wkDeform( out vec3 P, out vec3 N ) {
	float s = position.z;
	WkFrame fr = wkSpineAt( s );
	float th = position.x;
	float rd = max( fr.rad - 0.25, 0.2 ) * position.y;
	vec3 q = vec3( sin( th ) * rd * 1.06 + wkHeadYaw( s ), cos( th ) * rd * 0.94, s );
	vec3 eA = normalize( vec3( cos( th ), - sin( th ), 0.0 ) );
	vec3 eR = normalize( vec3( sin( th ) / 1.06, cos( th ) / 0.94, 0.0 ) );
	P = wkBend( q, fr );
	N = wkBendN( normal.x * eA + normal.y * eR + vec3( 0.0, 0.0, normal.z ), fr );
	vWkT = wkBendN( eA, fr );
	vWkB = wkBendN( vec3( 0.0, 0.0, 1.0 ), fr );
	vWkUV = uv / 5.0;
	vWkM = uv;
	vWkS = s;
	vWkSandY = fr.sandY;
	vWkVar = vec4( 3.0, 1.0, aEmit );
	vWkDim = vec2( 1.0 );
}
`,
  // Rigid parts (bone set, petals): authored in spine space at the rest radius, scaled by
  // the live radius. Petals (aPetal >= 0) rotate about their hinge first.
  rigid: /* glsl */ `
attribute vec2 aEmit;
attribute vec4 aHinge;
attribute vec3 aAxis;
attribute vec4 aTan;
void wkDeform( out vec3 P, out vec3 N ) {
	vec3 q = position;
	vec3 n = normal;
	vec3 t = aTan.xyz;
	if ( aHinge.w >= 0.0 ) {
		float a = ( aHinge.w < 1.5 ? uJaw : uJawLow ) * 0.9599;
		q = aHinge.xyz + wkRodrigues( q - aHinge.xyz, aAxis, a );
		n = wkRodrigues( n, aAxis, a );
		t = wkRodrigues( t, aAxis, a );
	}
	float s = q.z;
	WkFrame fr = wkSpineAt( s );
	float k = fr.rad / wkRestR( clamp( s, 0.0, 160.0 ) );
	q.xy *= k;
	q.x += wkHeadYaw( s );
	P = wkBend( q, fr );
	N = wkBendN( n, fr );
	vWkT = wkBendN( t, fr );
	vWkB = normalize( cross( N, vWkT ) ) * aTan.w;
	vWkUV = uv / 5.0;
	vWkM = uv;
	vWkS = s;
	vWkSandY = fr.sandY;
	vWkVar = vec4( 3.0, 1.0, aEmit );
	vWkDim = vec2( 1.0 );
}
`,
  // Sail spines: instanced bent blades. position = (across -1..1, height 0..1, chord -1..1).
  spine: /* glsl */ `
attribute vec4 aSpine;
vec3 wkBladeAxis( float h, float H, float sweep0, out vec3 dir ) {
	float bend = 0.45;
	float phi = sweep0 + bend * h;
	dir = vec3( 0.0, cos( phi ), sin( phi ) );
	float c = ( sin( sweep0 + bend * h ) - sin( sweep0 ) ) / bend;
	float d = ( cos( sweep0 ) - cos( sweep0 + bend * h ) ) / bend;
	return H * vec3( 0.0, c, d );
}
void wkDeform( out vec3 P, out vec3 N ) {
	float s0 = aSpine.x, th = aSpine.y, H = aSpine.z;
	float h = position.y;
	float sweep0 = 0.436 + ( 1.0 - uSail ) * 0.698;
	vec3 dirL;
	vec3 ax = wkBladeAxis( h, H, sweep0, dirL );
	// Local blade frame: radial out (y), along s (z), across (x).
	vec3 eA = normalize( vec3( cos( th ), - sin( th ), 0.0 ) );
	vec3 eR = normalize( vec3( sin( th ), cos( th ), 0.0 ) );
	vec3 eZ = vec3( 0.0, 0.0, 1.0 );
	vec3 dirQ = eR * dirL.y + eZ * dirL.z;
	vec3 chord = normalize( - eR * dirL.z + eZ * dirL.y );
	// Visibly tapered ray: a heavy bony root boss narrowing to a hooked point.
	float boss = 1.0 + 0.9 * ( 1.0 - smoothstep( 0.0, 0.2, h ) );
	float wChord = ( 0.55 * pow( 1.0 - h, 1.1 ) + 0.04 ) * boss * ( 0.7 + 0.04 * H );
	float wSide = ( 0.34 * pow( 1.0 - h, 1.2 ) + 0.03 ) * boss;
	float sMid = s0 + ax.z;
	WkFrame fr0 = wkSpineAt( s0 );
	float rootR = fr0.rad - 0.35;
	vec3 root = vec3( sin( th ) * rootR * 1.06, cos( th ) * rootR * 0.94, s0 );
	vec3 q = root + eR * ax.y + eZ * ax.z + eA * position.x * wSide + chord * position.z * wChord;
	vec3 nl = normalize( eA * position.x / wSide + chord * position.z / wChord );
	WkFrame fr = wkSpineAt( q.z );
	P = wkBend( q, fr );
	N = wkBendN( nl, fr );
	vWkT = wkBendN( chord, fr );
	vWkB = wkBendN( dirQ, fr );
	vWkUV = uv / 5.0 + vec2( aSpine.w * 3.7, 0.0 );
	vWkM = uv;
	vWkS = q.z;
	vWkSandY = fr.sandY;
	vWkVar = vec4( 3.0, 1.0, 0.0, 0.0 );
	vWkDim = vec2( 1.0 );
}
`,
  // Membranes between consecutive spines in a row: position = (a 0..1, b 0..1, 0),
  // aMem = (sA, sB, theta, side), aMemH = (heightA, heightB, seed).
  membrane: /* glsl */ `
attribute vec4 aMem;
attribute vec3 aMemH;
vec3 wkBladePoint( float s0, float th, float H, float h ) {
	float sweep0 = 0.436 + ( 1.0 - uSail ) * 0.698;
	float bend = 0.45;
	float c = ( sin( sweep0 + bend * h ) - sin( sweep0 ) ) / bend;
	float d = ( cos( sweep0 ) - cos( sweep0 + bend * h ) ) / bend;
	WkFrame fr0 = wkSpineAt( s0 );
	float rootR = fr0.rad - 0.35;
	vec3 eR = normalize( vec3( sin( th ), cos( th ), 0.0 ) );
	return vec3( sin( th ) * rootR * 1.06, cos( th ) * rootR * 0.94, s0 ) + eR * H * c + vec3( 0.0, 0.0, H * d );
}
void wkDeform( out vec3 P, out vec3 N ) {
	float a = position.x, b = position.y;
	float th = aMem.z;
	// Catenary sag between ray tips: the free edge hangs in a scallop, deepest mid-panel.
	float sa = sin( 3.14159 * a );
	float sag = 1.0 - 0.3 * pow( sa, 0.8 ) * smoothstep( 0.2, 1.0, b );
	float hb = b * sag * 0.97;
	vec3 qa = wkBladePoint( aMem.x, th, aMemH.x, hb );
	vec3 qb = wkBladePoint( aMem.y, th, aMemH.y, hb );
	vec3 q = mix( qa, qb, a );
	float edge = b * sa;
	vec3 eA = normalize( vec3( cos( th ), - sin( th ), 0.0 ) );
	float sp = 3.0 + 9.0 * uSpeed01;
	// Billow: the panel bellies outward under wind and speed, plus flutter at the free edge.
	float bil = ( 0.35 + 0.55 * uSpeed01 ) * sa * sin( 3.14159 * min( b * 1.1, 1.0 ) ) * mix( aMemH.x, aMemH.y, a ) * 0.09;
	float flut = 0.18 * sin( q.z * 1.7 + uTime * sp + aMemH.z * 6.0 ) * edge;
	q += eA * aMem.w * bil + eA * flut;
	// Normal tilt from the billow slope along a (approximate, keeps lighting curved).
	float dBil = ( 0.35 + 0.55 * uSpeed01 ) * 3.14159 * cos( 3.14159 * a ) * sin( 3.14159 * min( b * 1.1, 1.0 ) ) * 0.09 * mix( aMemH.x, aMemH.y, a );
	vec3 alongQ = normalize( vec3( 0.0, 0.0, max( abs( aMem.y - aMem.x ), 0.5 ) ) );
	WkFrame fr = wkSpineAt( q.z );
	P = wkBend( q, fr );
	N = wkBendN( normalize( eA * aMem.w - alongQ * dBil * aMem.w / max( abs( aMem.y - aMem.x ), 0.5 ) ), fr );
	vWkT = wkBendN( vec3( 0.0, 0.0, 1.0 ), fr );
	vWkB = wkBendN( normalize( vec3( sin( th ), cos( th ), 0.0 ) ), fr );
	vWkUV = vec2( q.z / 5.0, hb * mix( aMemH.x, aMemH.y, a ) / 5.0 );
	vWkM = vec2( q.z, hb * mix( aMemH.x, aMemH.y, a ) );
	vWkS = q.z;
	vWkSandY = fr.sandY;
	vWkVar = vec4( a, b, aMemH.z, 0.0 );
	vWkDim = vec2( 1.0 );
}
`,
};

const VERT_AFTER_BEGINNORMAL = /* glsl */ `
vec3 wkP;
wkDeform( wkP, objectNormal );
`;
const VERT_AFTER_BEGIN = /* glsl */ `
transformed = wkP;
vWkPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vWkN = normalize( mat3( modelMatrix ) * objectNormal );
vWkT = normalize( mat3( modelMatrix ) * vWkT );
vWkB = normalize( mat3( modelMatrix ) * vWkB );
vWkSandY += modelMatrix[ 3 ].y;
`;
const DEPTH_AFTER_BEGIN = /* glsl */ `
vec3 wkNd;
wkDeform( transformed, wkNd );
`;

// ---------------------------------------------------------------------------------------
// Fragment shading
// ---------------------------------------------------------------------------------------

const FRAG_PARS = /* glsl */ `
uniform sampler2D tHideA;
uniform sampler2D tHideB;
uniform sampler2D tDetail;
uniform vec3 cDark;
uniform vec3 cMid;
uniform vec3 cCrack;
uniform vec3 cPale;
uniform vec3 cStain;
uniform vec4 uMatParams;   // crack multiplier, wear multiplier, roughness offset, texture scale
uniform vec3 uTeal;
uniform vec3 uThroat;
uniform vec3 uBacklit;
uniform float uGlow;
uniform float uSurge;
uniform float uDust;
uniform float uWet;
uniform float uTime;
uniform float uJaw;
uniform vec3 uSandColor;
uniform vec3 uSunDirW;
uniform vec3 uSunColW;
uniform vec3 uSkyColW;
varying vec3 vWkPos;
varying vec3 vWkN;
varying vec3 vWkT;
varying vec3 vWkB;
varying vec2 vWkUV;
varying vec2 vWkM;
varying float vWkS;
varying float vWkSandY;
varying vec4 vWkVar;
varying vec2 vWkDim;
float wkHash( float n ) { return fract( sin( n ) * 43758.5453 ); }
vec2 wkTile( vec2 uv, float tile ) {
	vec2 o = vec2( mod( tile, 2.0 ), floor( tile * 0.5 ) ) * 0.5;
	return o + 0.012 + clamp( uv, 0.0, 1.0 ) * ( 0.5 - 0.024 );
}
`;

const FRAG_MAP = /* glsl */ `
float wkMirror = 1.0;
vec4 wkA; vec4 wkHB; float wkLow;
vec2 wkPU = vWkUV;
float wkPomShadow = 1.0;
float wkFace = vWkVar.w;   // plates: 0 top, 1 underside, 2 skirt
vec3 wkNw = normalize( vWkN );
#ifdef WK_PLATE
	bool wkSkirtF = wkFace > 1.5;
	float wkTileI = floor( vWkVar.x + 0.5 );
	wkMirror = vWkVar.y;
	if ( wkMirror < 0.0 && ! wkSkirtF ) wkPU.x = 1.0 - wkPU.x;
	if ( wkSkirtF ) {
		vec2 wkUvs = wkPU * 1.3;
		vec2 wkSuv = vec2( 0.5 ) + 0.012 + fract( wkUvs ) * ( 0.5 - 0.024 );
		vec2 wkGx = dFdx( wkUvs ) * 0.476, wkGy = dFdy( wkUvs ) * 0.476;
		wkA = textureGrad( tHideA, wkSuv, wkGx, wkGy );
		wkHB = textureGrad( tHideB, wkSuv, wkGx, wkGy );
		wkLow = 0.45;
	} else {
		#if WK_POM > 0
		if ( wkFace < 0.5 ) {
			// Parallax occlusion in the plate's tangent frame (relief depth ~9 cm).
			vec3 wkT0 = normalize( vWkT ), wkB0 = normalize( vWkB );
			vec3 wkVw = normalize( cameraPosition - vWkPos );
			vec3 wkVt = vec3( dot( wkVw, wkT0 ) * wkMirror, dot( wkVw, wkB0 ), max( dot( wkVw, wkNw ), 0.12 ) );
			vec2 wkPd = wkVt.xy / wkVt.z * 0.09 / max( vWkDim, vec2( 0.5 ) );
			vec2 wkG0 = dFdx( wkPU ) * 0.476, wkG1 = dFdy( wkPU ) * 0.476;
			#if WK_POM == 1
				float wkH0 = textureGrad( tHideA, wkTile( wkPU, wkTileI ), wkG0, wkG1 ).r;
				wkPU -= wkPd * ( 1.0 - wkH0 ) * 0.5;
			#else
				const float wkLayers = float( WK_POM );
				vec2 wkDuv = wkPd / wkLayers;
				float wkCur = 0.0;
				float wkD = 1.0 - textureGrad( tHideA, wkTile( wkPU, wkTileI ), wkG0, wkG1 ).r;
				vec2 wkUvP = wkPU;
				float wkDp = wkD;
				for ( int i = 0; i < WK_POM; i ++ ) {
					if ( wkCur >= wkD ) break;
					wkUvP = wkPU;
					wkDp = wkD;
					wkPU -= wkDuv;
					wkCur += 1.0 / wkLayers;
					wkD = 1.0 - textureGrad( tHideA, wkTile( wkPU, wkTileI ), wkG0, wkG1 ).r;
				}
				// Linear refine between the last two layers.
				float wkA1 = wkD - wkCur, wkA0 = wkDp - ( wkCur - 1.0 / wkLayers );
				float wkW = clamp( wkA1 / ( wkA1 - wkA0 + 1e-5 ), 0.0, 1.0 );
				wkPU = mix( wkPU, wkUvP, wkW );
				// Height-field self-shadow: a few taps from the hit toward the sun.
				vec3 wkLt = vec3( dot( uSunDirW, wkT0 ) * wkMirror, dot( uSunDirW, wkB0 ), dot( uSunDirW, wkNw ) );
				if ( wkLt.z > 0.02 ) {
					float wkHh = 1.0 - mix( wkD, wkDp, wkW );
					vec2 wkLd = wkLt.xy / max( wkLt.z, 0.08 ) * 0.09 / max( vWkDim, vec2( 0.5 ) );
					float wkOcc = 0.0;
					for ( int i = 1; i <= 4; i ++ ) {
						float f = float( i ) / 4.0;
						float hs = textureGrad( tHideA, wkTile( wkPU + wkLd * f * ( 1.0 - wkHh ), wkTileI ), wkG0, wkG1 ).r;
						wkOcc = max( wkOcc, ( hs - ( wkHh + f * ( 1.0 - wkHh ) ) ) * 6.0 );
					}
					wkPomShadow = 1.0 - clamp( wkOcc, 0.0, 0.75 );
				}
			#endif
		}
		#endif
		vec2 wkAuv = wkTile( wkPU, wkTileI );
		wkA = texture( tHideA, wkAuv );
		wkHB = texture( tHideB, wkAuv );
		wkLow = textureLod( tHideA, wkAuv, 5.0 ).r;
	}
#else
	vec2 wkUvs = wkPU * uMatParams.w;
	vec2 wkAuv = vec2( 0.5 ) + 0.012 + fract( wkUvs ) * ( 0.5 - 0.024 );
	vec2 wkGx = dFdx( wkUvs ) * 0.476, wkGy = dFdy( wkUvs ) * 0.476;
	wkA = textureGrad( tHideA, wkAuv, wkGx, wkGy );
	wkHB = textureGrad( tHideB, wkAuv, wkGx, wkGy );
	wkLow = 0.5 + 0.35 * sin( vWkS * 0.21 + wkPU.x * 2.0 ) * sin( vWkS * 0.067 + 1.3 );
#endif
float wkFp = length( fwidth( vWkM ) );
float wkDf = 1.0 - smoothstep( 0.006, 0.03, wkFp );
vec4 wkD4 = texture( tDetail, vWkM / 0.75 );
float wkCrack = clamp( wkA.a * uMatParams.x, 0.0, 1.0 );
float wkWear = clamp( wkA.b * uMatParams.y, 0.0, 1.0 );
// Openness: 1 on exposed relief, 0 in the deepest recesses (baked from height vs. its blur).
float wkCav = wkA.g;
float wkRecess = 1.0 - wkCav;
// Low-frequency scars and staining along the body so no two 20 m stretches match.
float wkScarN = sin( vWkS * 0.091 + 1.7 ) * sin( vWkS * 0.037 + 0.4 ) * sin( vWkS * 0.23 + wkPU.x );
float wkScar = smoothstep( 0.35, 0.6, wkScarN );
vec3 wkAlb = mix( cDark, cMid, smoothstep( 0.25, 0.75, wkLow + 0.3 * wkHB.b - 0.15 + 0.25 * vWkVar.z ) );
float wkLipV = 0.0;
#ifdef WK_PLATE
	wkAlb = mix( wkAlb, cStain, 0.35 * smoothstep( 0.5, 0.8, fract( wkPU.x * 5.0 + wkLow * 2.0 ) ) * wkPU.y );
	wkAlb *= 0.86 + 0.28 * vWkVar.z;
	if ( wkFace < 1.5 ) wkLipV = wkPU.y;
#endif
wkAlb = mix( wkAlb, cPale * 0.9, wkScar * 0.3 );
wkAlb = mix( wkAlb, cCrack, wkCrack );
wkAlb = mix( wkAlb, cPale, wkWear * 0.7 );
float wkRough = mix( 0.80, 0.50, wkWear );
wkRough = mix( wkRough, 0.95, wkCrack );
wkRough += ( wkHB.b - 0.5 ) * 0.12 + ( wkD4.b - 0.5 ) * 0.12 * wkDf + uMatParams.z;
// Sand dusting: only in recesses and in the sheltered strip behind the lip ahead, never on
// worn edges or the rear lips. Capped on open plate tops so the hide stays darker than sand.
float wkUp = smoothstep( 0.3, 0.9, wkNw.y );
float wkShelter = 0.0;
#ifdef WK_PLATE
	if ( wkFace < 0.5 ) wkShelter = 1.0 - smoothstep( 0.05, 0.38, wkPU.y );
#endif
float wkDust = wkUp * clamp( wkRecess * 1.1 * ( 1.0 - 0.75 * wkCrack ) + wkShelter * 0.75 + ( wkHB.b - 0.55 ) * 0.5, 0.0, 1.0 );
wkDust = min( wkDust, mix( 0.4, 1.0, max( wkRecess, wkShelter ) ) );
wkDust *= ( 1.0 - wkWear ) * ( 1.0 - smoothstep( 0.78, 0.95, wkLipV ) ) * uDust;
wkAlb = mix( wkAlb, uSandColor * ( 0.86 + 0.16 * wkD4.b ), wkDust );
wkRough = mix( wkRough, 0.93, wkDust );
// Damp band where the body has just come out of the sand, plus contact darkening.
float wkHs = vWkPos.y - vWkSandY;
float wkWet = ( 1.0 - smoothstep( 0.0, 2.2, wkHs ) ) * uWet;
wkAlb *= mix( 1.0, 0.6, wkWet );
wkRough = mix( wkRough, 0.34, wkWet * 0.7 );
wkAlb = mix( wkAlb, uSandColor * 0.55, wkWet * step( 0.62, wkHB.b ) * 0.45 );
float wkContact = mix( 0.55, 1.0, smoothstep( 0.0, 1.5, wkHs ) );
// Cavity is applied once, to indirect light, with a floor: blacks are not crushed.
float wkOccl = wkCav;
#ifdef WK_PLATE
	if ( wkFace < 0.5 ) wkOccl = min( wkOccl, mix( 0.35, 1.0, smoothstep( 0.0, 0.32, wkPU.y ) ) );
	else if ( wkFace < 1.5 ) wkOccl = 0.45;
#endif
float wkAO = mix( 0.55, 1.0, wkOccl ) * wkContact;
// Tangent-space normal: baked relief + micro detail, flattened under dust.
vec3 wkNt = vec3( ( wkHB.rg * 2.0 - 1.0 ) * vec2( wkMirror, 1.0 ), 0.0 );
wkNt.xy += ( wkD4.rg * 2.0 - 1.0 ) * 0.3 * wkDf;
wkNt.z = sqrt( max( 0.05, 1.0 - dot( wkNt.xy, wkNt.xy ) ) );
wkNt = normalize( mix( normalize( wkNt ), vec3( 0.0, 0.0, 1.0 ), wkDust * 0.6 ) );
// Emissive.
vec3 wkEmit = vec3( 0.0 );
float wkPulse = uSurge * pow( 0.5 + 0.5 * sin( 6.2832 * ( vWkS / 55.0 - uTime * 1.1 ) ), 6.0 );
#ifdef WK_PLATE
	// Teal leaks from the recess under each lip: the underside strip and the front of the
	// plate that sits under the lip ahead.
	float wkFrontG = 0.6 * ( 1.0 - smoothstep( 0.0, 0.11, wkPU.y ) ) * step( wkFace, 0.5 ) * smoothstep( 9.8, 10.8, vWkS );
	float wkSeam = step( 0.5, wkFace ) * step( wkFace, 1.5 ) * 0.7 * smoothstep( 0.55, 0.9, wkPU.y )
		+ wkFrontG * wkFrontG * ( 0.55 + 0.45 * wkRecess )
		+ wkCrack * 0.2 * ( 1.0 - smoothstep( 0.05, 0.22, wkPU.y ) ) * step( wkFace, 0.5 );
	wkEmit = uTeal * wkSeam * ( uGlow * 1.5 + wkPulse * 3.5 ) * ( 1.0 - wkDust );
#endif
#ifdef WK_CORE
	// The core is only ever seen as a thin line deep in a recess: dark, faint glow in cracks.
	wkEmit = uTeal * ( uGlow * 0.07 + wkPulse * 0.6 ) * ( 0.25 + 0.75 * wkCrack ) * vWkVar.z;
	// Throat: dark gullet with a small glow deep inside only.
	wkEmit += uThroat * 0.6 * pow( vWkVar.w, 5.0 );
	wkAlb = cDark;
	wkRough = 0.55;
	wkAO = mix( 0.25, 1.0, 1.0 - vWkVar.w );
	wkAlb *= mix( 1.0, 0.35, vWkVar.w );
#endif
#ifdef WK_RIGID
	// Sense sockets: dark rim and wall, glow falling off from the socket floor.
	float wkSock = vWkVar.z;
	wkAlb *= 1.0 - 0.8 * smoothstep( 0.02, 0.35, wkSock );
	wkAO *= 1.0 - 0.5 * smoothstep( 0.02, 0.5, wkSock );
	wkEmit = uTeal * pow( smoothstep( 0.2, 1.0, wkSock ), 1.5 ) * ( 1.5 + 3.5 * uGlow ) + uThroat * vWkVar.w;
#endif
#ifdef WK_PALATE
	// Wet flesh with longitudinal folds; out of sight until the jaw is clearly open.
	float wkFold = sin( vWkM.x * 6.2832 );
	wkAlb = mix( cDark, cMid, 0.5 + 0.5 * wkFold ) * ( 0.8 + 0.2 * wkHB.b );
	wkNt = normalize( vec3( 0.35 * cos( vWkM.x * 6.2832 ) + ( wkHB.r - 0.5 ) * 0.3, ( wkHB.g - 0.5 ) * 0.3, 1.0 ) );
	wkRough = 0.28;
	wkDust = 0.0;
	wkAO = mix( 0.5, 1.0, 0.5 + 0.5 * wkFold ) * mix( 0.35, 1.0, smoothstep( 0.15, 0.4, uJaw ) );
	wkEmit = uThroat * 0.15 * vWkVar.w * smoothstep( 0.18, 0.45, uJaw );
#endif
#ifdef WK_MEMBRANE
	// Thin translucent leather: dark root to amber edge, radiating veins and ribs.
	float wkA0 = vWkVar.x, wkB0 = vWkVar.y;
	float wkRay = wkA0 * 4.0 + 0.18 * sin( wkB0 * 4.0 + vWkVar.z * 9.0 ) * wkB0;
	float wkVeinD = abs( fract( wkRay ) - 0.5 );
	float wkVein = ( 1.0 - smoothstep( 0.0, 0.05 + 0.03 * ( 1.0 - wkB0 ), wkVeinD ) ) * ( 0.35 + 0.65 * ( 1.0 - wkB0 ) );
	float wkCross = ( 1.0 - smoothstep( 0.0, 0.025, abs( fract( wkB0 * 7.0 + 0.3 * sin( wkA0 * 9.0 + vWkVar.z * 5.0 ) ) - 0.5 ) ) ) * 0.4 * wkB0;
	float wkVeinAll = max( wkVein, wkCross );
	float wkWrinkle = 0.8 + 0.2 * wkHB.b;
	vec3 wkRoot = cDark * 0.8;
	vec3 wkEdgeC = cPale;
	wkAlb = mix( wkRoot, mix( cMid, wkEdgeC, smoothstep( 0.5, 1.0, wkB0 ) ), smoothstep( 0.0, 0.7, wkB0 ) );
	wkAlb = mix( wkAlb, cCrack, wkVeinAll * 0.7 ) * wkWrinkle;
	// Vein relief in membrane space (a, height).
	float wkVs = sign( fract( wkRay ) - 0.5 );
	wkNt = normalize( vec3( 0.0, 0.0, 1.0 ) + vec3( wkVs * wkVein * 0.5, 0.0, 0.0 ) + vec3( ( wkHB.rg * 2.0 - 1.0 ) * 0.25, 0.0 ) );
	wkCav = 1.0;
	wkAO = wkContact;
	wkAlb = mix( wkAlb, uSandColor, wkDust * 0.4 );
	wkRough = 0.72;
	// Holes and tatters from a dedicated mask: torn notches along the free edge, a few holes.
	float wkTat = wkHash( floor( vWkM.x * 0.9 ) + vWkVar.z * 31.0 );
	if ( wkB0 > 0.86 + 0.14 * fract( vWkM.x * 0.37 + wkTat ) && wkTat > 0.55 ) discard;
	vec2 wkHc = vec2( fract( vWkVar.z * 7.1 ) * 0.6 + 0.2, 0.55 + 0.3 * fract( vWkVar.z * 13.7 ) );
	if ( fract( vWkVar.z * 3.3 ) > 0.6 && length( ( vec2( wkA0, wkB0 ) - wkHc ) * vec2( 2.5, 1.6 ) ) < 0.09 + 0.03 * wkHB.b ) discard;
	vec3 wkNf = gl_FrontFacing ? wkNw : - wkNw;
	vec3 wkV = normalize( cameraPosition - vWkPos );
	float wkThick = clamp( 0.25 + 0.75 * ( 1.0 - wkB0 ) * 0.6 + wkVeinAll * 0.6, 0.0, 1.0 );
	float wkTr = pow( clamp( - dot( wkNf, uSunDirW ), 0.0, 1.0 ), 1.5 ) * ( 0.5 + 0.5 * pow( clamp( dot( - wkV, uSunDirW ), 0.0, 1.0 ), 2.0 ) );
	vec3 wkTint = mix( uBacklit * 0.6, uBacklit * vec3( 1.25, 1.0, 0.7 ), smoothstep( 0.2, 1.0, wkB0 ) );
	wkEmit = wkTint * wkTint * uSunColW * wkTr * 0.6 * ( 1.0 - wkThick ) * wkWrinkle * 2.2;
#endif
diffuseColor.rgb = wkAlb;
`;

const FRAG_ROUGH = /* glsl */ `
float roughnessFactor = clamp( wkRough, 0.3, 0.98 );
`;

const FRAG_NORMAL = /* glsl */ `
{
	vec3 wkTw = normalize( vWkT );
	vec3 wkBw = normalize( vWkB );
	vec3 wkNg = wkNw;
	#ifdef WK_MEMBRANE
		if ( ! gl_FrontFacing ) wkNg = - wkNg;
	#endif
	vec3 wkNn = normalize( wkTw * wkNt.x + wkBw * wkNt.y + wkNg * wkNt.z );
	normal = normalize( mat3( viewMatrix ) * wkNn );
}
`;

const FRAG_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += wkEmit;
`;

const FRAG_AO = /* glsl */ `
{
	reflectedLight.directDiffuse *= wkPomShadow;
	reflectedLight.directSpecular *= wkPomShadow * mix( 0.6, 1.0, wkCav );
	reflectedLight.indirectDiffuse *= wkAO;
	reflectedLight.indirectSpecular *= wkAO;
	// Warm bounce from the lit sand below and a soft sky rim, so the shadow side keeps form.
	vec3 wkNW = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
	vec3 wkVv = normalize( cameraPosition - vWkPos );
	float wkDown = clamp( 0.5 - 0.5 * wkNW.y, 0.0, 1.0 );
	float wkSunUp = clamp( uSunDirW.y * 2.5 + 0.15, 0.0, 1.0 );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColW * uSandColor * wkDown * 0.9 * wkSunUp * mix( 0.6, 1.0, wkAO );
	float wkRim = pow( 1.0 - clamp( dot( wkNW, wkVv ), 0.0, 1.0 ), 4.0 ) * clamp( 0.5 + 0.5 * wkNW.y, 0.0, 1.0 );
	reflectedLight.indirectSpecular += uSkyColW * wkRim * 0.22 * wkAO;
}
`;

/**
 * Splice a snippet into a shader at an include marker.
 * @param {string} src
 * @param {string} marker
 * @param {string} code
 * @param {'after'|'replace'|'before'} mode
 */
function patch(src, marker, code, mode) {
  if (!src.includes(marker)) throw new Error(`wormMaterial: shader marker missing: ${marker}`);
  if (mode === 'replace') return src.replace(marker, code);
  if (mode === 'before') return src.replace(marker, `${code}\n${marker}`);
  return src.replace(marker, `${marker}\n${code}`);
}

/**
 * @typedef {Object} Palette
 * @property {string} dark
 * @property {string} mid
 * @property {string} crack
 * @property {string} pale
 * @property {string} [stain]
 * @property {number} [crackMul]
 * @property {number} [wearMul]
 * @property {number} [roughOffset]
 * @property {number} [texScale]   tile repeats per 5 m (tileable parts)
 */

/**
 * Palettes (sRGB), tuned against realism bible 5 (albedo floor 0.045 linear).
 * @type {Record<string, Palette>}
 */
export const PALETTES = {
  plate: { dark: '#30261f', mid: '#54453a', crack: '#2a2019', pale: '#958570', stain: '#5e4a35', crackMul: 1, wearMul: 0.7, roughOffset: 0, texScale: 1 },
  bone: { dark: '#7a6c58', mid: '#a89a80', crack: '#463a2e', pale: '#d6cab2', crackMul: 0.5, wearMul: 1.1, roughOffset: 0.02, texScale: 1.6 },
  horn: { dark: '#3a2a20', mid: '#5b3f2a', crack: '#24180f', pale: '#b08a58', crackMul: 0.8, wearMul: 0.9, roughOffset: -0.15, texScale: 1.1 },
  palate: { dark: '#22100c', mid: '#4c2a22', crack: '#2a0d0a', pale: '#9a5444', crackMul: 0.3, wearMul: 0.3, roughOffset: -0.25, texScale: 3 },
  core: { dark: '#1d1512', mid: '#1d1512', crack: '#100a08', pale: '#1d1512', crackMul: 1, wearMul: 0, roughOffset: 0, texScale: 1.5 },
  spine: { dark: '#6c604f', mid: '#958770', crack: '#3c3127', pale: '#cfc2a8', crackMul: 0.4, wearMul: 1, roughOffset: 0, texScale: 2.5 },
  membrane: { dark: '#3a2419', mid: '#7a4a30', crack: '#3a2018', pale: '#b07a48', crackMul: 0, wearMul: 0, roughOffset: 0, texScale: 1 },
};

/**
 * Shared uniforms driven by `wormSystem` (WP1 3.2 table) plus the spine texture.
 * @param {THREE.DataTexture} spineTexture
 * @param {{tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture}} tex
 * @returns {Record<string, {value: any}>}
 */
export function createWakerUniforms(spineTexture, tex) {
  return {
    tSpine: { value: spineTexture },
    uDS: { value: SPINE_DS },
    uTime: { value: 0 },
    uJaw: { value: 0.05 },
    uJawLow: { value: 0.05 },
    uHeadYaw: { value: 0 },
    uSail: { value: 1 },
    uSpeed01: { value: 0 },
    uGlow: { value: 0.35 },
    uSurge: { value: 0 },
    uDust: { value: 0.85 },
    uWet: { value: 0.4 },
    uSandColor: { value: new THREE.Color('#c8a474') },
    uTeal: { value: new THREE.Color('#2fe0c8') },
    uThroat: { value: new THREE.Color('#ff7a30').multiplyScalar(1.4) },
    uBacklit: { value: new THREE.Color('#e08a48') },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uSunColW: { value: new THREE.Color(1, 1, 1) },
    uSkyColW: { value: new THREE.Color(0.45, 0.55, 0.75) },
    tHideA: { value: tex.tHideA },
    tHideB: { value: tex.tHideB },
    tDetail: { value: tex.tDetail },
  };
}

/**
 * Build one Waker colour material and its shadow-depth twin.
 * @param {'plate'|'tube'|'rigid'|'spine'|'membrane'} kind  deform path
 * @param {Palette} pal
 * @param {Record<string, {value: any}>} shared  uniforms from createWakerUniforms
 * @param {{core?: boolean, palate?: boolean, pom?: number, side?: THREE.Side, name: string}} opts  pom: parallax steps (plates)
 * @returns {{ material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial }}
 */
export function createWakerMaterial(kind, pal, shared, opts) {
  const own = {
    cDark: { value: new THREE.Color(pal.dark) },
    cMid: { value: new THREE.Color(pal.mid) },
    cCrack: { value: new THREE.Color(pal.crack) },
    cPale: { value: new THREE.Color(pal.pale) },
    cStain: { value: new THREE.Color(pal.stain || pal.mid) },
    uMatParams: { value: new THREE.Vector4(pal.crackMul ?? 1, pal.wearMul ?? 1, pal.roughOffset ?? 0, pal.texScale ?? 1) },
  };
  const defines = {};
  if (kind === 'plate') {
    defines.WK_PLATE = '';
    defines.WK_POM = String(opts.pom ?? 0);
  } else if (kind === 'membrane') defines.WK_MEMBRANE = '';
  else if (opts.palate) defines.WK_PALATE = '';
  else if (opts.core) defines.WK_CORE = '';
  else defines.WK_RIGID = '';

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.75,
    metalness: 0,
    side: opts.side ?? THREE.FrontSide,
  });
  material.name = `waker-${opts.name}`;
  material.defines = defines;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, own);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', SPINE_GLSL + DEFORM[kind], 'after');
    vs = patch(vs, '#include <beginnormal_vertex>', VERT_AFTER_BEGINNORMAL, 'after');
    vs = patch(vs, '#include <begin_vertex>', VERT_AFTER_BEGIN, 'after');
    shader.vertexShader = vs;
    let fs = shader.fragmentShader;
    fs = patch(fs, '#include <common>', FRAG_PARS, 'after');
    fs = patch(fs, '#include <map_fragment>', FRAG_MAP, 'replace');
    fs = patch(fs, '#include <roughnessmap_fragment>', FRAG_ROUGH, 'replace');
    fs = patch(fs, '#include <normal_fragment_maps>', FRAG_NORMAL, 'replace');
    fs = patch(fs, '#include <emissivemap_fragment>', FRAG_EMISSIVE, 'after');
    fs = patch(fs, '#include <aomap_fragment>', FRAG_AO, 'after');
    shader.fragmentShader = fs;
  };
  material.customProgramCacheKey = () => `waker-${opts.name}-2-${material.defines.WK_POM ?? ''}`;

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.name = `waker-${opts.name}-depth`;
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', SPINE_GLSL + DEFORM[kind], 'after');
    vs = patch(vs, '#include <begin_vertex>', DEPTH_AFTER_BEGIN, 'after');
    shader.vertexShader = vs;
  };
  depth.customProgramCacheKey = () => `waker-${opts.name}-depth-2`;
  return { material, depth };
}

// ---------------------------------------------------------------------------------------
// GPU bake of the hide masks (WP1 3.1)
// ---------------------------------------------------------------------------------------

const BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }
`;

const BAKE_COMMON = /* glsl */ `
precision highp float;
varying vec2 vUv;
vec2 bkHash2( vec2 p ) {
	p = vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) );
	return fract( sin( p ) * 43758.5453 );
}
float bkHash1( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
// Value noise with optional integer period (period <= 0: no wrap).
float bkNoise( vec2 p, vec2 per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	vec2 i1 = i + 1.0;
	if ( per.x > 0.0 ) { i = mod( i, per ); i1 = mod( i1, per ); }
	float a = bkHash1( i ), b = bkHash1( vec2( i1.x, i.y ) ), c = bkHash1( vec2( i.x, i1.y ) ), d = bkHash1( i1 );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
float bkFbm( vec2 p, vec2 per, int oct ) {
	float s = 0.0, a = 0.5;
	for ( int i = 0; i < 6; i ++ ) {
		if ( i >= oct ) break;
		s += a * bkNoise( p, per );
		p *= 2.0; per *= 2.0; a *= 0.5;
	}
	return s;
}
// Worley F1 and F2 with optional period.
vec2 bkWorley( vec2 p, vec2 per ) {
	vec2 i = floor( p ), f = fract( p );
	float f1 = 8.0, f2 = 8.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec2 g = vec2( float( x ), float( y ) );
		vec2 c = i + g;
		if ( per.x > 0.0 ) c = mod( c, per );
		vec2 o = bkHash2( c );
		float d = length( g + o - f );
		if ( d < f1 ) { f2 = f1; f1 = d; } else if ( d < f2 ) { f2 = d; }
	}
	return vec2( f1, f2 );
}
`;

// Pass 1: height field per atlas tile. Out: R height, G crack, B pits/grain, A scratches.
const BAKE_HEIGHT = /* glsl */ `
${BAKE_COMMON}
float bkSeg( vec2 p, vec2 a, vec2 b ) {
	vec2 pa = p - a, ba = b - a;
	float h = clamp( dot( pa, ba ) / dot( ba, ba ), 0.0, 1.0 );
	return length( pa - ba * h );
}
void main() {
	vec2 tileId = floor( vUv * 2.0 );
	vec2 uv = fract( vUv * 2.0 );
	float tile = tileId.x + 2.0 * tileId.y;
	bool tileable = tile > 2.5;
	vec2 off = vec2( tile * 17.31, tile * 9.77 );
	float u = uv.x, v = uv.y;
	float H = 0.0;
	// Fissure space stretched along the body so cracks run lengthwise and branch.
	vec2 per3 = tileable ? vec2( 4.0, 1.0 ) : vec2( 0.0 );
	vec2 per7 = tileable ? vec2( 9.0, 3.0 ) : vec2( 0.0 );
	vec2 warp = vec2( bkFbm( uv * 4.0 + off, tileable ? vec2( 4.0 ) : vec2( 0.0 ), 4 ), bkFbm( uv * 4.0 + off + 7.3, tileable ? vec2( 4.0 ) : vec2( 0.0 ), 4 ) ) - 0.5;
	vec2 wM = bkWorley( vec2( u * 4.0, v * 1.2 ) + warp * 0.55 + off, per3 );
	float crackM = 1.0 - smoothstep( 0.0, 0.055, wM.y - wM.x );
	vec2 wm = bkWorley( vec2( u * 9.0, v * 2.5 ) + warp * 0.9 + off * 1.3, per7 );
	float crackm = ( 1.0 - smoothstep( 0.0, 0.035, wm.y - wm.x ) ) * smoothstep( 0.35, 0.6, bkFbm( uv * 3.0 + off + 3.1, tileable ? vec2( 3.0 ) : vec2( 0.0 ), 3 ) );
	if ( ! tileable ) {
		// Dome and growth lamellae: flat shelves with a sharp rear-facing drop.
		float au = abs( 2.0 * u - 1.0 );
		H += 0.55 * sqrt( max( 0.0, 1.0 - au * au ) ) * smoothstep( 0.0, 0.15, v );
		float d = v + 0.4 * pow( au, 1.6 ) + 0.035 * bkFbm( uv * 3.0 + off, vec2( 0.0 ), 3 );
		float x = d * 9.0 + 1.5 * bkFbm( uv * 5.0 + off, vec2( 0.0 ), 3 );
		H += 0.05 * smoothstep( 0.0, 0.8, fract( x ) ) * ( 1.0 - smoothstep( 0.8, 1.0, fract( x ) ) ) + 0.08 * d;
		crackM *= smoothstep( 0.02, 0.1, v ) * smoothstep( 0.02, 0.08, 0.5 - abs( u - 0.5 ) );
	} else {
		H += 0.35 + 0.25 * bkFbm( uv * vec2( 3.0, 2.0 ) + off, vec2( 3.0, 2.0 ), 4 );
		float x = ( v + 0.05 * bkFbm( uv * vec2( 4.0, 4.0 ), vec2( 4.0 ), 3 ) ) * 10.0;
		H += 0.025 * smoothstep( 0.0, 0.8, fract( x ) ) * ( 1.0 - smoothstep( 0.8, 1.0, fract( x ) ) );
	}
	H -= 0.60 * crackM + 0.45 * crackm;
	// Pitting: two scales, size and density varied by a low-frequency mask so the pits gather
	// in weathered patches instead of a uniform stipple.
	float pd = bkFbm( uv * 2.5 + off + 19.0, tileable ? vec2( 2.0, 2.0 ) : vec2( 0.0 ), 3 );
	vec2 wp = bkWorley( uv * vec2( 48.0, 40.0 ) + off, tileable ? vec2( 48.0, 40.0 ) : vec2( 0.0 ) );
	float pr = 0.06 + 0.16 * bkHash1( floor( uv * vec2( 48.0, 40.0 ) + off ) ) * smoothstep( 0.35, 0.75, pd );
	float pit = smoothstep( pr, pr * 0.3, wp.x ) * smoothstep( 0.42, 0.6, pd + 0.25 * bkNoise( uv * 14.0 + off, tileable ? vec2( 14.0 ) : vec2( 0.0 ) ) );
	vec2 wq = bkWorley( uv * vec2( 14.0, 11.0 ) + off * 0.7, tileable ? vec2( 14.0, 11.0 ) : vec2( 0.0 ) );
	float pitB = smoothstep( 0.16, 0.06, wq.x ) * step( 0.72, bkHash1( floor( uv * vec2( 14.0, 11.0 ) + off * 0.7 ) + 3.1 ) );
	pit = max( pit, pitB );
	H -= 0.08 * pit;
	// Scratches along the direction of travel.
	float scr = 0.0;
	for ( int i = 0; i < 40; i ++ ) {
		float fi = float( i ) + tile * 41.0;
		vec2 c = vec2( bkHash1( vec2( fi, 1.3 ) ), bkHash1( vec2( fi, 7.1 ) ) );
		float ang = ( bkHash1( vec2( fi, 3.7 ) ) - 0.5 ) * 0.42;
		float len = 0.1 + 0.4 * bkHash1( vec2( fi, 5.9 ) );
		float wdt = 0.002 + 0.002 * bkHash1( vec2( fi, 9.2 ) );
		vec2 dir = vec2( sin( ang ), cos( ang ) ) * len * 0.5;
		vec2 q = uv;
		if ( tileable ) q = c + mod( uv - c + 0.5, 1.0 ) - 0.5;
		float dd = bkSeg( q, c - dir, c + dir );
		scr = max( scr, ( 1.0 - smoothstep( wdt * 0.5, wdt, dd ) ) * ( 0.5 + 0.5 * bkHash1( vec2( fi, 2.2 ) ) ) );
	}
	H -= 0.05 * scr;
	float grain = bkFbm( uv * 90.0 + off, tileable ? vec2( 90.0 ) : vec2( 0.0 ), 3 );
	H += ( grain - 0.5 ) * 0.06;
	gl_FragColor = vec4( H, max( crackM, crackm * 0.85 ), clamp( pit * 0.7 + grain * 0.6, 0.0, 1.0 ), scr );
}
`;

// Pass 2: derived masks. uOut 0 -> tHideA (height, cavity, wear, crack), 1 -> tHideB
// (normal xy, pits/grain, scratches).
const BAKE_DERIVE = /* glsl */ `
${BAKE_COMMON}
uniform sampler2D tH;
uniform float uTexel;
uniform float uOut;
uniform float uNormalStrength;
float hAt( vec2 p ) { return texture( tH, p ).r; }
void main() {
	vec2 tileId = floor( vUv * 2.0 );
	vec2 uv = fract( vUv * 2.0 );
	bool tileable = tileId.x + 2.0 * tileId.y > 2.5;
	vec4 h = texture( tH, vUv );
	float blur = textureLod( tH, vUv, 4.0 ).r;
	float e = uTexel;
	float tl = hAt( vUv + vec2( - e, e ) ), t = hAt( vUv + vec2( 0.0, e ) ), tr = hAt( vUv + vec2( e, e ) );
	float l = hAt( vUv + vec2( - e, 0.0 ) ), r = hAt( vUv + vec2( e, 0.0 ) );
	float bl = hAt( vUv + vec2( - e, - e ) ), b = hAt( vUv + vec2( 0.0, - e ) ), br = hAt( vUv + vec2( e, - e ) );
	float gx = ( tr + 2.0 * r + br ) - ( tl + 2.0 * l + bl );
	float gy = ( tl + 2.0 * t + tr ) - ( bl + 2.0 * b + br );
	vec3 n = normalize( vec3( - gx * uNormalStrength, - gy * uNormalStrength, 1.0 ) );
	// Openness: 1 on raised relief, falling toward 0 in recesses and crack floors.
	float cav = clamp( 0.78 + 4.0 * ( h.r - blur ) - 0.5 * h.g, 0.0, 1.0 );
	float wear = clamp( 3.5 * ( h.r - blur ) - 0.05, 0.0, 1.0 );
	if ( ! tileable ) {
		float dRear = ( 1.0 - 0.4 * pow( abs( 2.0 * uv.x - 1.0 ), 1.6 ) ) - uv.y;
		float dSide = 0.5 - abs( uv.x - 0.5 );
		wear += smoothstep( 0.12, 0.0, dRear ) + 0.5 * smoothstep( 0.06, 0.0, dSide );
	}
	wear = clamp( wear, 0.0, 1.0 ) * ( 1.0 - h.g );
	if ( uOut < 0.5 ) gl_FragColor = vec4( clamp( h.r, 0.0, 1.0 ), cav, wear, h.g );
	else gl_FragColor = vec4( n.xy * 0.5 + 0.5, h.b, h.a );
}
`;

// Micro detail: tileable RG normal, B roughness.
const BAKE_DETAIL = /* glsl */ `
${BAKE_COMMON}
float dh( vec2 p ) {
	vec2 w = bkWorley( p * 24.0, vec2( 24.0 ) );
	return bkFbm( p * 32.0, vec2( 32.0 ), 4 ) * 0.6 + smoothstep( 0.0, 0.5, w.x ) * 0.4;
}
void main() {
	float e = 1.0 / 512.0;
	float c = dh( vUv ), x = dh( vUv + vec2( e, 0.0 ) ), y = dh( vUv + vec2( 0.0, e ) );
	vec3 n = normalize( vec3( ( c - x ) * 18.0, ( c - y ) * 18.0, 1.0 ) );
	gl_FragColor = vec4( n.xy * 0.5 + 0.5, bkFbm( vUv * 16.0 + 5.0, vec2( 16.0 ), 3 ), 1.0 );
}
`;

/**
 * Bake the hide mask textures on the GPU (WP1 3.1). Run once at startup.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} size  atlas size (2 x 2 tiles)
 * @returns {{ tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture, dispose: () => void }}
 */
export function bakeHideTextures(renderer, size) {
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  renderer.autoClear = true;

  const mk = (s, type, mips) =>
    new THREE.WebGLRenderTarget(s, s, {
      type,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: mips,
      minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      colorSpace: THREE.NoColorSpace,
      anisotropy: 8,
    });

  const rtH = mk(size, THREE.HalfFloatType, true);
  const rtA = mk(size, THREE.UnsignedByteType, true);
  const rtB = mk(size, THREE.UnsignedByteType, true);
  const rtD = mk(512, THREE.UnsignedByteType, true);

  const run = (frag, target, uniforms = {}) => {
    const mat = new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(scene, cam);
    mat.dispose();
  };

  run(BAKE_HEIGHT, rtH);
  const derive = { tH: { value: rtH.texture }, uTexel: { value: 1 / size }, uOut: { value: 0 }, uNormalStrength: { value: size / 1080 } };
  run(BAKE_DERIVE, rtA, derive);
  derive.uOut.value = 1;
  run(BAKE_DERIVE, rtB, derive);
  run(BAKE_DETAIL, rtD);

  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAutoClear;
  quad.geometry.dispose();
  rtH.dispose();

  return {
    tHideA: rtA.texture,
    tHideB: rtB.texture,
    tDetail: rtD.texture,
    dispose() {
      rtA.dispose();
      rtB.dispose();
      rtD.dispose();
    },
  };
}

/**
 * Create every Waker material over one shared uniforms object. Keeps the stub's factory
 * name so `wormSystem` can call `createWormMaterial(ctx)` and pass the result to
 * `createWormMesh(ctx, materials)`.
 * @param {import('../main.js').Ctx} ctx
 * @returns {WakerMaterials}
 */
export function createWormMaterial(ctx) {
  let preset = presetOf(ctx.quality);
  let bakeSize = BAKE_SIZE[preset];
  let baked = bakeHideTextures(ctx.renderer, bakeSize);
  const spineData = new Float32Array(SPINE_NODES * 3 * 4);
  const spineTexture = new THREE.DataTexture(spineData, SPINE_NODES, 3, THREE.RGBAFormat, THREE.FloatType);
  spineTexture.minFilter = THREE.NearestFilter;
  spineTexture.magFilter = THREE.NearestFilter;
  spineTexture.generateMipmaps = false;
  spineTexture.needsUpdate = true;
  const uniforms = createWakerUniforms(spineTexture, baked);

  const plate = createWakerMaterial('plate', PALETTES.plate, uniforms, { name: 'plate', pom: POM_STEPS[preset] });
  const core = createWakerMaterial('tube', PALETTES.core, uniforms, { name: 'core', core: true });
  const bone = createWakerMaterial('rigid', PALETTES.bone, uniforms, { name: 'bone' });
  const horn = createWakerMaterial('rigid', PALETTES.horn, uniforms, { name: 'horn' });
  const palate = createWakerMaterial('rigid', PALETTES.palate, uniforms, { name: 'palate', palate: true });
  const spine = createWakerMaterial('spine', PALETTES.spine, uniforms, { name: 'spine' });
  const membrane = createWakerMaterial('membrane', PALETTES.membrane, uniforms, { name: 'membrane', side: THREE.DoubleSide });
  const all = [plate, core, bone, horn, palate, spine, membrane];
  // Integration (wp/sand): the baked far terrain shadow, measured from the sand under each
  // spine node (vWkSandY is relative to the head, the group's origin), so the risen body
  // clears the crest that shades the sand it ploughs.
  const farShadow = ctx.world?.farShadow;
  if (farShadow) for (const m of all) farShadow.install(m.material, { lift: 'vSwTsWorld.y - ( vWkSandY + modelMatrix[ 3 ].y )' });

  // Quality changes: re-bake the hide at the new size and switch the parallax step count.
  const offQuality = ctx.events?.on?.('quality:change', () => {
    const next = presetOf(ctx.quality);
    if (next === preset) return;
    preset = next;
    plate.material.defines.WK_POM = String(POM_STEPS[preset]);
    plate.material.needsUpdate = true;
    if (BAKE_SIZE[preset] !== bakeSize) {
      bakeSize = BAKE_SIZE[preset];
      const old = baked;
      baked = bakeHideTextures(ctx.renderer, bakeSize);
      uniforms.tHideA.value = baked.tHideA;
      uniforms.tHideB.value = baked.tHideB;
      uniforms.tDetail.value = baked.tDetail;
      api.textures = baked;
      old.dispose();
    }
  });

  const api = {
    uniforms,
    spineData,
    spineTexture,
    textures: baked,
    plate,
    core,
    bone,
    horn,
    palate,
    spine,
    membrane,
    /** Current preset the bundle is built for. */
    get preset() {
      return preset;
    },
    dispose() {
      offQuality?.();
      for (const m of all) {
        m.material.dispose();
        m.depth.dispose();
      }
      spineTexture.dispose();
      baked.dispose();
    },
  };
  return api;
}

/**
 * @typedef {Object} WakerMaterials
 * @property {Record<string, {value: any}>} uniforms  shared, see WP1 3.2 drivers
 * @property {Float32Array} spineData   91 x 3 x RGBA, written by wormMesh.writeSpine
 * @property {THREE.DataTexture} spineTexture
 * @property {{tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture}} textures
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} plate
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} core
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} bone
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} horn
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} palate
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} spine
 * @property {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} membrane
 * @property {() => void} dispose
 */
