/**
 * The Waker's hide (docs/specs/waker-worm-design.md): GPU-baked bark-and-leather masks, the
 * spine-deform shader chunk shared by every Waker part, and every Waker material with a
 * matching shadow-depth material.
 *
 * Every Waker vertex is authored in spine space `q = (lateral, dorsal, s)` and bent in the
 * vertex shader by `tSpine` (WORM.NODE x 3 RGBA float texels, see wormMesh.js). One uniforms
 * object is shared by every material, so `wormSystem` drives the whole creature through it.
 *
 * Parts and their deform paths:
 * - `tube`  the ringed body: position = (theta, relief offset m, s), `aRing` = (ring
 *           coordinate, relief-in-geometry flag, ring length, radius factor). The rings bunch
 *           inside a bend and stretch outside, and a slow peristaltic swell runs tail-ward.
 * - `lip`   the four lips: three key poses (closed, half, open) blended by the mouth-open
 *           amount (`uJaw`, 0..1; below MOUTH_DEAD the mouth is closed).
 * - `tooth` instanced teeth on the lips' inner faces (they fold flat as the lips close) and
 *           on down the throat.
 * - `rigid` static spine-space parts: the gullet and the Caller's rig.
 *
 * Frame convention: the spine texture stores forward `f` (toward the snout) and an up hint.
 * The shader derives `r = cross(f, up)` (the animal's right) and `u = cross(r, f)`, and maps
 * spine space `(x, y, +s)` to `(r, u, -f)`: a proper rotation, so authored winding and normals
 * survive the bend.
 * @module worm/wormMaterial
 */
import * as THREE from 'three';
import { WORM, bodyRadiusGLSL } from './wormSim.js';

/** Number of spine nodes and their spacing: the simulation's, one source of truth. */
export const SPINE_NODES = WORM.NODE;
export const SPINE_DS = WORM.DS;
/** The head swings into a turn over the first HEAD_YAW_S metres (the head length). */
export const HEAD_YAW_S = WORM.HEAD_LEN;
const f1 = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** Hide bake size per quality preset (one tileable 8 m square). */
export const BAKE_SIZE = { low: 512, medium: 1024, high: 2048, ultra: 2048 };

/**
 * Ring-groove parallax steps per preset, used where the rings are not in the geometry (the
 * simpler rings far along the body): none on Low.
 */
export const POM_STEPS = { low: 0, medium: 3, high: 6, ultra: 10 };

/** Peak emissive strength of the groove glow (times uTeal, at uGrooveGlow = 1): faint. */
export const GROOVE_GLOW = 0.3;
/** Teeth curve toward a point this far down the throat: [nearest arc position, depth beyond]. */
export const TOOTH_AIM = [4, 16];
/** Tooth curvature: sideways offset of the tip as a fraction of the length. */
export const TOOTH_CURVE = 0.3;
/** Gullet rib spacing, metres (wormMesh GULLET_RIB uses the same number). */
export const GULLET_RIB_M = 1.5;

/** World size of one hide tile, metres (u around the body, v along it). */
export const HIDE_TILE_M = 8;

/**
 * Mouth-open amounts (`uJaw`, the sim's `state.jaw`) at or below this are a closed mouth: the
 * cruise mouth stays shut and its teeth are not drawn. MOUTH_DEAD..1 maps onto closed..open.
 */
export const MOUTH_DEAD = 0.1;

/**
 * Gape: as the mouth opens the head and throat distend, so the open maw is as wide as the
 * body behind it. ROOT_S: arc position of the lip root (full distension from there forward);
 * END_S: where the distension has faded out; K: radius factor at the lip root for the closed,
 * half and open poses.
 */
export const GAPE = Object.freeze({ ROOT_S: 4, END_S: 50, K: [1, 1.4, 1.7] });

/**
 * JS twin of the shader's gape factor: radius multiplier at arc s for a mouth-open amount.
 * @param {number} s arc length behind the snout
 * @param {number} jaw mouth-open amount 0..1 (uJaw)
 */
export function gapeAt(s, jaw) {
  const t = Math.min(1, Math.max(0, (jaw - MOUTH_DEAD) / (1 - MOUTH_DEAD)));
  const k = GAPE.K[0] * (1 - t) * (1 - 2 * t) + GAPE.K[1] * 4 * t * (1 - t) + GAPE.K[2] * t * (2 * t - 1);
  const x = Math.min(1, Math.max(0, (s - GAPE.ROOT_S) / (GAPE.END_S - GAPE.ROOT_S)));
  return 1 + (k - 1) * (1 - x * x * (3 - 2 * x));
}

/** Band profile exponent of a ring (wormMesh RING_FLAT uses the same number). */
export const RING_PROFILE = 0.5;

/** Peristaltic swell: amplitude (fraction of radius) and wavelength, metres (design 2). */
export const SWELL = { amp: 0.03, wave: 60 };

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
  if (s >= HEAD_YAW_S) return 0;
  const t = Math.min(1, Math.max(0, (HEAD_YAW_S - s) / HEAD_YAW_S));
  return HEAD_YAW_SIGN * yaw * (HEAD_YAW_S - s) * t * t * (3 - 2 * t);
}

/**
 * JS twin of the shader's peristaltic swell factor (radius multiplier) at arc s for phase p.
 * The swell fades out over the head, around the saddle (the rider sits on a fixed height) and
 * toward the tail tip.
 * @param {number} s
 * @param {number} phase  uPeri
 */
export function swellAt(s, phase) {
  const sm = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const saddle = 1 - Math.exp(-(((s - WORM.SADDLE_S) / 22) ** 2));
  return 1 + SWELL.amp * Math.sin(2 * Math.PI * (s / SWELL.wave - phase)) * sm(20, 60, s) * saddle * (1 - sm(360, WORM.LENGTH, s));
}

// ---------------------------------------------------------------------------------------
// Spine deformation (GLSL). Shared by colour and depth materials.
// ---------------------------------------------------------------------------------------

const SPINE_GLSL = /* glsl */ `
uniform highp sampler2D tSpine;
uniform float uDS;
uniform float uTime;
uniform float uPeri;
uniform float uJaw;
uniform float uJawLow;
uniform float uHeadYaw;
uniform float uSpeed01;
uniform float uFlutter;
struct WkFrame { vec3 p; vec3 f; vec3 u; vec3 r; float rad; float sandY; float em; };
WkFrame wkSpineAt( float s ) {
	float x = clamp( s / uDS, 0.0, ${f1(WORM.NODE - 1.001)} );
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
vec3 wkSpineF( float s ) {
	float x = clamp( s / uDS, 0.0, ${f1(WORM.NODE - 1.001)} );
	int i = int( x ); float k = x - float( i );
	return normalize( mix( texelFetch( tSpine, ivec2( i, 1 ), 0 ).xyz, texelFetch( tSpine, ivec2( i + 1, 1 ), 0 ).xyz, k ) );
}
// Spine space -> object space. Past either end the body continues straight along f.
vec3 wkBend( vec3 q, WkFrame fr ) {
	float sc = clamp( q.z, 0.0, ${f1(WORM.LENGTH)} );
	return fr.p + fr.r * q.x + fr.u * q.y - fr.f * ( q.z - sc );
}
vec3 wkBendN( vec3 n, WkFrame fr ) { return normalize( fr.r * n.x + fr.u * n.y - fr.f * n.z ); }
float wkSmooth( float x ) { x = clamp( x, 0.0, 1.0 ); return x * x * ( 3.0 - 2.0 * x ); }
// Mouth-open amount -> pose parameter: closed below the dead zone.
float wkJawT( float j ) { return clamp( ( j - ${f1(MOUTH_DEAD)} ) / ${f1(1 - MOUTH_DEAD)}, 0.0, 1.0 ); }
// Rest radius profile (bodyRadius): rigid parts are authored against it.
${bodyRadiusGLSL('wkRestR')}
// Peristaltic swell (swellAt in JS): faded over the head, around the saddle and at the tail.
float wkSwell( float s ) {
	float sad = 1.0 - exp( - pow( ( s - ${f1(WORM.SADDLE_S)} ) / 22.0, 2.0 ) );
	return 1.0 + ${f1(SWELL.amp)} * sin( 6.28318 * ( s / ${f1(SWELL.wave)} - uPeri ) ) * smoothstep( 20.0, 60.0, s ) * sad * ( 1.0 - smoothstep( 360.0, ${f1(WORM.LENGTH)}, s ) );
}
// The head looks into the turn before the body follows. uHeadYaw keeps its spec meaning:
// positive turns the head toward spec +r = cross(up, f), which is -x in this spine space.
float wkHeadYaw( float s ) { return s < ${f1(HEAD_YAW_S)} ? ${HEAD_YAW_SIGN.toFixed(1)} * uHeadYaw * ( ${f1(HEAD_YAW_S)} - s ) * smoothstep( ${f1(HEAD_YAW_S)}, 0.0, s ) : 0.0; }
vec3 wkLag( vec3 a, vec3 b, vec3 c, float t ) {
	return a * ( 1.0 - t ) * ( 1.0 - 2.0 * t ) + b * 4.0 * t * ( 1.0 - t ) + c * t * ( 2.0 * t - 1.0 );
}
// Gape (gapeAt in JS): the head and throat distend as the mouth opens.
float wkGape( float s ) {
	float t = wkJawT( max( uJaw, uJawLow ) );
	float k = ${f1(GAPE.K[0])} * ( 1.0 - t ) * ( 1.0 - 2.0 * t ) + ${f1(GAPE.K[1])} * 4.0 * t * ( 1.0 - t ) + ${f1(GAPE.K[2])} * t * ( 2.0 * t - 1.0 );
	return 1.0 + ( k - 1.0 ) * ( 1.0 - smoothstep( ${f1(GAPE.ROOT_S)}, ${f1(GAPE.END_S)}, s ) );
}
// Rigid spine-space point: follow the live radius (and the swell), the head yaw and the bend.
void wkRigid( inout vec3 q, inout vec3 n, inout vec3 t, out WkFrame fr ) {
	float s = q.z;
	fr = wkSpineAt( s );
	float sc = clamp( s, 0.0, ${f1(WORM.LENGTH)} );
	float k = fr.rad / wkRestR( sc ) * wkSwell( sc );
	q.xy *= k;
	q.x += wkHeadYaw( s );
	n = wkBendN( n, fr );
	t = wkBendN( t, fr );
	q = wkBend( q, fr );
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
varying vec4 vWkDim;
varying vec4 vWkG;
`;

/** Per-kind attribute declarations and `wkDeform(out pos, out normal)` bodies. */
const DEFORM = {
  // The ringed body. position = (theta from dorsal, relief offset m, s); normal = local
  // (around, radial, along) of the rest surface including the relief.
  tube: /* glsl */ `
attribute vec4 aRing;
attribute vec4 aGroove;
void wkDeform( out vec3 P, out vec3 N ) {
	float s = position.z;
	WkFrame fr = wkSpineAt( s );
	float th = position.x;
	vec2 cs = vec2( sin( th ), cos( th ) );
	// Bend: -df/ds points to the centre of the bend. Rings bunch (deeper grooves) on the
	// inside and stretch (shallower) on the outside.
	vec3 dF = ( wkSpineF( s + 3.0 ) - wkSpineF( s - 3.0 ) ) / 6.0;
	float bunch = clamp( - ( dot( dF, fr.r ) * cs.x + dot( dF, fr.u ) * cs.y ) * fr.rad, -0.4, 0.4 );
	float belly = smoothstep( 0.2, 0.9, - cs.y );
	float gk = ( 1.0 + 2.0 * bunch ) * ( 1.0 - 0.45 * belly );
	float sc = clamp( s, 0.0, ${f1(WORM.LENGTH)} );
	float rd = fr.rad * wkSwell( sc ) * wkGape( s ) * aRing.w + position.y * gk;
	vec3 q = vec3( cs.x * rd * 1.06 + wkHeadYaw( s ), cs.y * rd * 0.94, s );
	vec3 eA = normalize( vec3( cs.y * 1.06, - cs.x * 0.94, 0.0 ) );
	vec3 eR = normalize( vec3( cs.x / 1.06, cs.y / 0.94, 0.0 ) );
	vec3 nl = normalize( vec3( normal.x, normal.y, normal.z * gk ) );
	P = wkBend( q, fr );
	N = wkBendN( nl.x * eA + nl.y * eR + vec3( 0.0, 0.0, nl.z ), fr );
	vWkT = wkBendN( eA, fr );
	vWkB = wkBendN( vec3( 0.0, 0.0, 1.0 ), fr );
	float rr = wkRestR( sc );
	vWkUV = vec2( th * rr, s );
	vWkM = vWkUV;
	vWkS = s;
	vWkSandY = fr.sandY;
	vWkVar = vec4( th, aRing.x, aRing.y, aRing.z );
	vWkDim = vec4( bunch, belly, rr, aRing.w );
	vWkG = aGroove;
}
`,
  // The four lips: three key poses (position = closed, aMid, aOpen) blended by the jaw.
  // aLip = (dorsal weight, side 0 hide .. 1 flesh, v root..rim, across -1..1).
  lip: /* glsl */ `
attribute vec3 aMid;
attribute vec3 aOpen;
attribute vec3 aNMid;
attribute vec3 aNOpen;
attribute vec4 aLip;
void wkDeform( out vec3 P, out vec3 N ) {
	float t = wkJawT( mix( uJawLow, uJaw, aLip.x ) );
	vec3 q = wkLag( position, aMid, aOpen, t );
	vec3 n = normalize( wkLag( normal, aNMid, aNOpen, t ) + vec3( 0.0, 0.0, 1e-4 ) );
	vec3 tg = normalize( cross( vec3( 0.0, 0.0, 1.0 ), n ) + vec3( 1e-4, 0.0, 0.0 ) );
	float s0 = q.z;
	WkFrame fr;
	wkRigid( q, n, tg, fr );
	P = q;
	N = n;
	vWkT = tg;
	vWkB = normalize( cross( n, tg ) );
	vWkUV = uv;
	vWkM = uv;
	vWkS = s0;
	vWkSandY = fr.sandY;
	vWkVar = aLip;
	vWkDim = vec4( t, 0.0, 0.0, 0.0 );
	vWkG = vec4( 0.0 );
}
`,
  // Teeth: instanced thick cones (unit radius, unit height along +y). iC0..2 = base point and
  // iD0..2 = axis for the closed, half and open poses (the axis lies flat along the gum while
  // closed and stands up as the lips peel back); iS = (base radius, length, dorsal weight,
  // seed, + 1 when broken). The shader curves each tooth toward the throat.
  tooth: /* glsl */ `
attribute vec3 iC0;
attribute vec3 iC1;
attribute vec3 iC2;
attribute vec3 iD0;
attribute vec3 iD1;
attribute vec3 iD2;
attribute vec4 iS;
void wkDeform( out vec3 P, out vec3 N ) {
	float t = wkJawT( mix( uJawLow, uJaw, iS.z ) );
	vec3 c = wkLag( iC0, iC1, iC2, t );
	vec3 d = normalize( wkLag( iD0, iD1, iD2, t ) + vec3( 0.0, 0.0, 1e-4 ) );
	// Curve toward a point down the throat.
	vec3 g = vec3( 0.0, 0.0, max( c.z, ${f1(TOOTH_AIM[0])} ) + ${f1(TOOTH_AIM[1])} ) - c;
	vec3 bt = normalize( g - d * dot( g, d ) + vec3( 1e-4, 0.0, 0.0 ) );
	vec3 tg = cross( d, bt );
	float grow = 0.35 + 0.65 * smoothstep( 0.0, 0.35, t );
	float len = iS.y * grow;
	float rb = iS.x * ( 0.6 + 0.4 * grow );
	float y = position.y;
	float curve = ${f1(TOOTH_CURVE)};
	vec3 q = c + ( tg * position.x + bt * position.z ) * rb + d * ( y * len ) + bt * ( curve * y * y * len );
	vec3 nl = normalize( tg * normal.x / rb + bt * normal.z / rb + d * ( normal.y / len - 2.0 * curve * y * normal.z / rb ) );
	float s0 = q.z;
	WkFrame fr;
	wkRigid( q, nl, tg, fr );
	P = q;
	N = nl;
	vWkT = tg;
	vWkB = normalize( cross( nl, tg ) );
	vWkUV = vec2( atan( position.z, position.x ) * rb + iS.w * 7.0, y * len );
	vWkM = vWkUV;
	vWkS = s0;
	vWkSandY = fr.sandY;
	vWkVar = vec4( y, iS.w, t, 0.0 );
	vWkDim = vec4( 0.0 );
	vWkG = vec4( 0.0 );
}
`,
  // Static spine-space parts. aPart = (part, flutter weight, misc, misc); aCol = linear colour.
  // part: 0 gullet wall, 1 gullet end, 2 rope / strap, 3 woven pad, 4 cloth strip.
  rigid: /* glsl */ `
attribute vec4 aPart;
attribute vec3 aCol;
varying vec3 vWkCol;
void wkDeform( out vec3 P, out vec3 N ) {
	vec3 q = position;
	vec3 n = normal;
	if ( aPart.y > 0.0 ) {
		// Cloth strips flutter backward in the wind of travel, more toward the free end.
		vec2 rad = normalize( q.xy + vec2( 1e-4 ) );
		vec2 acr = vec2( rad.y, - rad.x );
		float w = aPart.y;
		float spd = 0.35 + 0.65 * uSpeed01;
		float ph = uTime * ( 5.0 + 7.0 * uSpeed01 ) - q.z * 1.7 + aPart.z * 6.28;
		float lift = w * w * ( 0.25 + 0.9 * spd ) * ( 0.6 + 0.4 * sin( ph ) );
		q.xy += rad * lift + acr * w * ( 0.25 * sin( ph * 0.7 + 1.3 ) ) * ( 0.5 + uFlutter );
		q.z += w * 0.4 * spd;
		n = normalize( n + vec3( acr * 0.6 * cos( ph ), 0.0 ) * w );
	}
	vec3 tg = normalize( cross( vec3( 0.0, 0.0, 1.0 ), n ) + vec3( 1e-4, 0.0, 0.0 ) );
	float s0 = q.z;
	q.xy *= wkGape( s0 );
	WkFrame fr;
	wkRigid( q, n, tg, fr );
	P = q;
	N = n;
	vWkT = tg;
	vWkB = normalize( cross( n, tg ) );
	vWkUV = uv;
	vWkM = uv;
	vWkS = s0;
	vWkSandY = fr.sandY;
	vWkVar = aPart;
	vWkDim = vec4( 0.0 );
	vWkCol = aCol;
	vWkG = vec4( 0.0 );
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
uniform vec3 cHide;
uniform vec3 cOchre;
uniform vec3 cUmber;
uniform vec3 cDust;
uniform vec3 cBelly;
uniform vec3 cCrack;
uniform vec3 cFlesh;
uniform vec3 cFleshDeep;
uniform vec3 cBone;
uniform vec3 cAmber;
uniform vec3 uTeal;
uniform float uGrooveGlow;
uniform float uDust;
uniform float uWet;
uniform float uTime;
uniform float uPeri;
uniform float uSilhouette;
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
varying vec4 vWkDim;
varying vec4 vWkG;
#ifdef WK_RIG
varying vec3 vWkCol;
#endif
float wkHash( float n ) { return fract( sin( n ) * 43758.5453 ); }
// Ring profile below the crown (metres, <= 0) at distance x from the nearest groove centre:
// a low convex band and a narrow groove. Matches ringOffset() in wormMesh.js closely.
float wkRingH( float x, float L, float gw, float b, float d ) {
	float band = - b * ( 1.0 - pow( max( sin( 3.14159 * clamp( x / L, 0.0, 0.5 ) ), 1e-4 ), ${f1(RING_PROFILE)} ) );
	return band - d * ( 1.0 - smoothstep( 0.0, gw, x ) );
}
`;

const FRAG_MAP = /* glsl */ `
vec3 wkNw = normalize( vWkN );
vec3 wkTw = normalize( vWkT );
vec3 wkBw = normalize( vWkB );
vec3 wkV = normalize( cameraPosition - vWkPos );
vec3 wkN = wkNw;
vec3 wkAlb = cHide;
float wkRough = 0.85;
float wkAO = 1.0;
float wkSpecK = 1.0;
vec3 wkEmit = vec3( 0.0 );
float wkHs = vWkPos.y - vWkSandY;
float wkPx = length( fwidth( vWkPos ) );
#if defined( WK_HIDE ) || defined( WK_LIP )
	// Hide texture: one tileable 8 m square of bark and leather (furrows along the body,
	// polygonal cracking, pits, sand-polished high spots).
	#ifdef WK_HIDE
		float wkTh = vWkVar.x;
		float wkRc = vWkVar.y;
		float wkGeo = vWkVar.z;
		float wkLr = max( vWkVar.w, 0.5 );
		float wkRid = floor( wkRc );
		float wkH1 = wkHash( wkRid * 1.713 + 3.1 );
		float wkH2 = wkHash( wkRid * 2.371 + 7.7 );
		float wkGw = max( vWkG.x, 0.05 );
		float wkB = vWkG.y;
		float wkD = vWkG.z;
		// Pixel footprint along the body, metres: rings resolve, then fade to their average.
		float wkAaW = fwidth( wkRc ) * wkLr;
		float wkAa = 1.0 - smoothstep( 0.6 * wkGw, 2.5 * wkGw, wkAaW );
		float wkPh = wkRc - wkRid;
		#if WK_POM > 0
		if ( wkGeo < 0.5 && wkAa > 0.01 ) {
			// Groove parallax along the body where the rings are not in the geometry.
			float vn = max( dot( wkV, wkNw ), 0.15 );
			float vb = dot( wkV, wkBw );
			float stepS = - vb / vn / float( WK_POM );
			float depth = 0.0;
			float ph = wkPh;
			for ( int i = 0; i < WK_POM; i ++ ) {
				float xg = min( ph, 1.0 - ph ) * wkLr;
				float hh = - wkRingH( xg, wkLr, wkGw, wkB, wkD );
				if ( depth >= hh ) break;
				depth += ( wkB + wkD ) / float( WK_POM );
				ph = clamp( ph + stepS * ( wkB + wkD ) / float( WK_POM ) / wkLr, 0.0, 1.0 );
			}
			wkPh = mix( wkPh, ph, wkAa );
		}
		#endif
		// Ragged groove edges: lumps of 1 to 2 m push the groove line about.
		float wkRag = texture( tHideB, vWkUV / vec2( 7.0, 5.0 ) + vec2( wkH2 * 0.31, 0.0 ) ).a - 0.5;
		float wkDg = min( wkPh, 1.0 - wkPh ) * wkLr * ( 1.0 + 1.1 * wkRag * wkAa );
		// A ring stays readable as a band long after its groove is thinner than a pixel.
		float wkAaR = 1.0 - smoothstep( 0.22, 0.55, fwidth( wkRc ) );
		float wkBand = ( 1.0 - smoothstep( 0.0, 0.32, min( wkPh, 1.0 - wkPh ) + wkRag * 0.12 ) ) * wkAaR;
		float wkFw = texture( tHideB, vWkUV / vec2( 19.0, 47.0 ) + vec2( wkH1 * 0.53, wkH2 * 0.2 ) ).a;
		float wkFw2 = texture( tHideB, vWkUV / vec2( 5.3, 8.7 ) + vec2( wkH1 * 0.53, wkH2 * 0.2 ) ).a;
		// Secondary creases: most rings carry a shallower fold part of the way round.
		float wkC1 = mix( 0.3, 0.7, wkHash( wkRid * 5.137 + 1.9 ) );
		float wkCs = step( 0.35, wkHash( wkRid * 4.71 + 2.3 ) ) * clamp( 0.6 + 0.9 * sin( wkTh * ( 2.0 + floor( wkH1 * 3.0 ) ) + wkH2 * 6.28 ), 0.0, 1.0 );
		float wkCd = ( wkPh - wkC1 - 0.03 * sin( wkTh * 7.0 + wkH1 * 9.0 ) ) * wkLr + wkRag * 0.35;
		float wkCrease = ( 1.0 - smoothstep( 0.0, 0.3, abs( wkCd ) ) ) * wkCs * wkAa * ( 0.4 + 0.6 * smoothstep( 0.3, 0.6, wkFw2 ) );
		// Long furrows along the body, 2 to 4 m apart, meandering, broken at every ring.
		float wkFx = vWkUV.x / 3.3 + 1.2 * wkFw + 0.6 * wkFw2 + wkH1 * 5.0;
		float wkFf = abs( fract( wkFx ) - 0.5 ) * 2.0;
		// Furrows come and go along the ring and from ring to ring: never a grid.
		float wkFk = smoothstep( 0.42, 0.62, wkFw2 + 0.3 * ( wkFw - 0.5 ) + 0.2 * ( wkH2 - 0.5 ) ) * ( 1.0 - smoothstep( 0.5, 2.5, wkPx ) );
		float wkFwid = 0.1 + 0.16 * wkFw;
		float wkFurrow = ( 1.0 - smoothstep( 0.0, wkFwid, wkFf ) ) * wkFk;
		float wkFurWall = smoothstep( 0.0, wkFwid, wkFf ) * ( 1.0 - smoothstep( wkFwid, wkFwid + 0.3, wkFf ) ) * wkFk * ( fract( wkFx ) < 0.5 ? - 1.0 : 1.0 );
		float wkDors = cos( wkTh );
		float wkSide = abs( sin( wkTh ) );
		float wkBelly = vWkDim.y;
		float wkGmAvg = clamp( 1.3 * wkGw / ( 0.5 * wkLr ), 0.0, 1.0 ) * 0.5;
		float wkGm = mix( wkGmAvg, 1.0 - smoothstep( 0.0, wkGw * 1.3, wkDg ), wkAa );
		float wkFloor = mix( wkGmAvg * 0.4, 1.0 - smoothstep( 0.0, wkGw * 0.6, wkDg ), wkAa );
		// Forks and merges: a few rings carry a short slanted groove on one flank.
		float wkFs = wkH1 > 0.5 ? 1.0 : - 1.0;
		float wkF0 = mix( 0.8, 1.5, wkH2 );
		float wkSpan = smoothstep( wkF0, wkF0 + 0.25, wkTh * wkFs ) * ( 1.0 - smoothstep( wkF0 + 0.5, wkF0 + 0.85, wkTh * wkFs ) ) * step( 0.78, wkHash( wkRid * 3.3 + 9.1 ) );
		float wkDf = abs( wkPh - 0.5 - 0.1 * ( wkTh * wkFs - wkF0 ) ) * wkLr;
		float wkFork = ( 1.0 - smoothstep( 0.0, wkGw * 0.9, wkDf ) ) * wkSpan * wkAa;
		wkGm = max( wkGm, max( wkFork * 0.8, wkCrease * 0.6 ) );
		// Analytic ring relief where the geometry has none (simpler rings far along the body).
		float wkWall = ( 1.0 - smoothstep( wkGw * 0.3, wkGw * 1.3, wkDg ) );
		vec3 wkXd = ( wkPh < 0.5 ? 1.0 : - 1.0 ) * wkBw;
		float wkTilt = ( 1.0 - wkGeo ) * wkAa * ( wkWall * 1.1 + 0.2 * abs( cos( 3.14159 * wkPh ) ) );
		wkTilt += wkFork * 0.8;
		wkN = normalize( wkNw - wkXd * wkTilt );
		// Crease and furrow walls (in shading at every tier).
		wkN = normalize( wkN + wkBw * sign( - wkCd ) * wkCrease * ( 1.0 - wkCrease ) * 1.5 + wkTw * wkFurWall * 0.6 );
		vec2 wkRuv = vWkUV + vec2( wkH1, wkH2 ) * 37.0;
	#else
		// Lip hide: radial wrinkles converging on the seam.
		float wkSideL = vWkVar.y;
		float wkVl = vWkVar.z;
		float wkAc = vWkVar.w;
		float wkDors = 0.5;
		float wkSide = 0.5;
		float wkBelly = 0.0;
		float wkGm = 0.0;
		float wkFloor = 0.0;
		float wkAa = 1.0;
		float wkBand = 0.0;
		float wkFurrow = 0.0;
		float wkH1 = 0.3;
		float wkH2 = 0.6;
		float wkLr = 3.0;
		float wkDg = 1.0;
		vec2 wkRuv = vWkUV;
	#endif
	vec2 wkTuv = wkRuv / ${f1(HIDE_TILE_M)};
	vec4 wkTA = texture( tHideA, wkTuv );
	vec4 wkTB = texture( tHideB, wkTuv );
	float wkMacro = texture( tHideB, wkRuv / 61.0 + vec2( 0.37, 0.11 ) ).a;
	// Close-up grit (the rider's 2 m view).
	float wkNear = 1.0 - smoothstep( 0.004, 0.03, wkPx );
	vec4 wkD4 = texture( tDetail, vWkM / 0.9 );
	vec3 wkNt = vec3( ( wkTB.rg * 2.0 - 1.0 ) * 0.75, 0.0 );
	wkNt.xy += ( wkD4.rg * 2.0 - 1.0 ) * 0.35 * wkNear;
	wkAlb = mix( cHide, cOchre, smoothstep( 0.3, 0.75, wkMacro + 0.3 * ( wkH1 - 0.5 ) ) );
	// Ring-to-ring tone, grime gathered toward the grooves, dark furrows.
	wkAlb *= ( 0.86 + 0.26 * wkTA.r ) * ( 0.88 + 0.24 * wkH2 ) * ( 1.0 - 0.3 * wkBand ) * ( 1.0 - 0.35 * wkFurrow );
	float wkCrack = wkTA.a * ( 1.0 - 0.6 * wkBelly ) * ( 0.55 + 0.45 * wkMacro );
	float wkCrown = smoothstep( 0.15, 0.4, wkDg / wkLr );
	float wkPolish = wkTA.b * mix( wkCrown, 1.0, wkBelly );
	wkAlb = mix( wkAlb, cDust * 1.08, wkPolish * 0.25 );
	// Cracks: dark where open, dust-filled (paler) on the upper body.
	float wkCrackDust = smoothstep( 0.2, 0.8, wkNw.y ) * uDust * ( 1.0 - wkBelly );
	wkAlb = mix( wkAlb, mix( cCrack, cDust * 0.92, wkCrackDust * 0.7 ), wkCrack * 0.45 );
	wkAlb *= 1.0 - 0.3 * wkTB.b;
	wkAlb = mix( wkAlb, cBelly, wkBelly * 0.75 );
	wkAlb *= 0.92 + 0.16 * wkD4.b * wkNear;
	float wkTop = smoothstep( 0.35, 0.95, wkNw.y ) * ( 1.0 - wkBelly );
	wkAlb = mix( wkAlb, cDust, wkTop * 0.4 * uDust );
	wkAlb = mix( wkAlb, cUmber, wkGm * 0.85 );
	wkRough = 0.88 - wkPolish * 0.13 - wkBelly * 0.1 + wkCrack * 0.08 + ( wkD4.b - 0.5 ) * 0.1 * wkNear;
	wkAO = ( 1.0 - 0.6 * wkGm ) * mix( 0.6, 1.0, wkTA.g ) * ( 1.0 - 0.3 * wkCrack ) * ( 1.0 - 0.3 * wkBand ) * ( 1.0 - 0.5 * wkFurrow );
	wkSpecK = mix( 0.35, 0.7, wkPolish );
	#ifdef WK_LIP
		// Radial wrinkles on the outer lip, converging toward the rim.
		float wkWr = sin( wkAc * 31.0 + sin( wkVl * 9.0 ) * 1.2 ) * smoothstep( 0.05, 0.6, wkVl );
		wkNt.x += 0.35 * wkWr;
		wkAO *= 1.0 - 0.25 * max( 0.0, - wkWr ) * smoothstep( 0.05, 0.6, wkVl );
		// Lip-edge darkening into the seam.
		wkAlb *= mix( 1.0, 0.7, smoothstep( 0.75, 1.0, abs( wkAc ) ) * ( 1.0 - vWkDim.x ) );
	#endif
	wkNt.z = sqrt( max( 0.05, 1.0 - dot( wkNt.xy, wkNt.xy ) ) );
	wkN = normalize( wkTw * wkNt.x + wkBw * wkNt.y + wkN * wkNt.z );
	#ifdef WK_HIDE
		// Head: a ring of shallow sense dimples behind the lips, and radial wrinkles.
		if ( vWkS < 16.0 ) {
			float wkA = ( wkTh + 3.14159 ) / 6.28318 * 14.0;
			float wkAf = fract( wkA ) - 0.5;
			vec2 wkDd = vec2( wkAf * 6.28318 / 14.0 * vWkDim.z / 0.85, ( vWkS - 10.0 ) / 0.75 );
			float wkDl = length( wkDd );
			float wkDm = 1.0 - smoothstep( 0.6, 1.05, wkDl );
			wkN = normalize( wkN + ( wkTw * wkDd.x + wkBw * wkDd.y ) * wkDm * 0.7 );
			wkAO *= 1.0 - 0.35 * wkDm;
			wkAlb *= 1.0 - 0.12 * wkDm;
			float wkRw = sin( wkTh * 46.0 + sin( vWkS * 0.9 ) * 0.6 ) * ( 1.0 - smoothstep( 4.0, 13.0, vWkS ) );
			wkN = normalize( wkN + wkTw * 0.3 * wkRw * wkAa );
		}
		// Sand packed in the upper grooves and lying in drifts on the back.
		float wkSandG = clamp( wkFloor * 1.3 + 0.35 * wkGm, 0.0, 1.0 ) * smoothstep( -0.2, 0.45, wkDors ) * smoothstep( -0.2, 0.4, wkNw.y + 0.15 ) * ( 0.7 + 0.3 * wkTA.g );
		float wkDn = texture( tHideB, vWkUV / vec2( 27.0, 41.0 ) + vec2( wkH1 * 0.07, 0.0 ) ).a;
		float wkDrift = smoothstep( 0.5, 0.64, wkDn + 0.3 * wkGm + 0.08 * wkTB.b ) * smoothstep( 0.6, 0.94, wkNw.y );
		float wkSand = clamp( max( wkSandG, wkDrift ), 0.0, 1.0 ) * uDust;
		wkAlb = mix( wkAlb, uSandColor * ( 0.86 + 0.16 * wkTA.g ), wkSand );
		wkRough = mix( wkRough, 0.95, wkSand );
		wkN = normalize( mix( wkN, wkNw, wkSand * 0.8 ) );
		wkAO = mix( wkAO, max( wkAO, 0.8 ), wkSand );
		wkSpecK = mix( wkSpecK, 0.4, wkSand );
		// Identity: faint teal light from deep inside the flank grooves (never a stripe).
		// Only the groove floor, in patches along the groove: a glow from within, never a stripe.
		float wkPatch = smoothstep( 0.38, 0.62, wkFw2 + 0.22 * sin( wkTh * 3.0 + wkH1 * 6.28 ) );
		float wkDeep = mix( wkGmAvg * 0.2, 1.0 - smoothstep( 0.0, wkGw * 0.5, wkDg ), wkAa ) * ( 0.25 + 0.75 * wkPatch );
		float wkFlank = smoothstep( 0.3, 0.8, wkSide ) * ( 1.0 - 0.6 * wkBelly );
		float wkLook = mix( 0.5, 1.0, smoothstep( 0.0, 0.6, dot( wkV, wkNw ) ) );
		float wkPulse = 0.75 + 0.25 * sin( vWkS * 0.105 - uPeri * 6.28318 );
		wkEmit = uTeal * uGrooveGlow * ${f1(GROOVE_GLOW)} * wkFlank * ( 1.0 - 0.85 * wkSand ) * wkPulse * ( wkDeep * wkLook + 0.05 * wkGm );
	#endif
#endif
#ifdef WK_LIP
	// Inner face: dark gum ridges running in the teeth's spiral rows; hidden while closed.
	{
		float wkSf = smoothstep( 0.3, 0.9, vWkVar.y );
		float wkGp = vWkVar.z * 46.0 + vWkVar.w * 5.5;
		float wkFold = sin( wkGp );
		vec3 wkFl = mix( cFlesh, cFleshDeep, clamp( smoothstep( 0.7, 0.0, vWkVar.z ) * 0.7 + 0.3 - 0.3 * wkFold, 0.0, 1.0 ) );
		wkFl *= 0.8 + 0.25 * wkTA.r;
		wkAlb = mix( wkAlb, wkFl, wkSf );
		wkRough = mix( wkRough, 0.5 + 0.15 * wkTA.g, wkSf );
		vec3 wkNf = normalize( wkNw + wkBw * 0.4 * cos( wkGp ) );
		wkN = normalize( mix( wkN, wkNf, wkSf ) );
		wkAO = mix( wkAO, mix( 0.3, 1.0, smoothstep( 0.0, 0.6, vWkVar.z ) ) * mix( 0.4, 1.0, smoothstep( 0.1, 0.5, vWkDim.x ) ) * ( 0.8 + 0.2 * wkFold ), wkSf );
		wkSpecK = mix( wkSpecK, 0.6, wkSf );
	}
#endif
#ifdef WK_FLESH
	// Gullet: dark and ribbed, falling away to black, with a faint teal glow far down.
	{
		float wkDepth = clamp( vWkVar.z, 0.0, 1.0 );
		float wkDark = 1.0 - smoothstep( 0.0, 0.55, wkDepth );
		float wkRib = sin( vWkS * 6.28318 / ${f1(GULLET_RIB_M)} );
		wkAlb = mix( cFlesh, cFleshDeep, 0.6 + 0.4 * wkRib ) * ( 0.04 + 0.96 * wkDark * wkDark );
		wkN = normalize( wkNw + wkBw * 0.55 * cos( vWkS * 6.28318 / ${f1(GULLET_RIB_M)} ) );
		wkAO = ( 0.03 + 0.5 * wkDark * wkDark ) * ( 0.75 + 0.25 * wkRib );
		if ( vWkVar.x > 0.5 ) { wkAlb = vec3( 0.004 ); wkAO = 0.02; }
		wkRough = 0.7;
		wkSpecK = 0.25 * wkDark * wkDark;
		float wkDeepG = smoothstep( 0.5, 1.0, wkDepth );
		wkEmit = uTeal * ( 0.018 + 0.05 * uGrooveGlow ) * wkDeepG * wkDeepG * ( 0.7 + 0.3 * wkRib );
	}
#endif
#ifdef WK_TOOTH
	// Teeth: thick and opaque, ivory to amber-brown, darker worn tips, sand-stained bases.
	{
		vec4 wkTA = texture( tHideA, vWkUV / 2.6 );
		float wkY = vWkVar.x;
		float wkSeed = fract( vWkVar.y );
		float wkBroken = step( 1.0, vWkVar.y );
		vec3 wkIv = mix( cBone, cAmber, smoothstep( 0.3, 0.95, wkSeed ) * 0.85 );
		wkAlb = wkIv * ( 0.82 + 0.26 * wkTA.r );
		// Growth lines along the tooth and fine cracks.
		wkAlb *= 0.92 + 0.08 * sin( wkY * 23.0 + wkSeed * 40.0 );
		wkAlb = mix( wkAlb, cCrack, wkTA.a * 0.3 );
		float wkTip = smoothstep( mix( 0.55, 0.2, wkBroken ), 1.0, wkY );
		wkAlb = mix( wkAlb, cAmber * 0.4, wkTip * 0.8 );
		wkAlb = mix( wkAlb, uSandColor * 0.62, ( 1.0 - smoothstep( 0.0, 0.32, wkY ) ) * 0.7 );
		wkRough = mix( 0.48, 0.72, wkTA.g ) + 0.15 * wkTip;
		wkAO = mix( 0.3, 1.0, smoothstep( 0.0, 0.5, wkY ) );
		wkSpecK = 0.85;
	}
#endif
#ifdef WK_RIG
	// The Caller's rig: rope, straps, a woven pad and cloth strips (vertex colours).
	{
		wkAlb = vWkCol;
		float wkPart = vWkVar.x;
		if ( wkPart > 2.5 && wkPart < 3.5 ) {
			// Woven pad: over-under weave with faded stripes.
			vec2 w = vWkUV * vec2( 22.0, 22.0 );
			float wv = step( 0.5, fract( floor( w.x ) * 0.5 + floor( w.y ) * 0.5 ) );
			float wf = mix( sin( fract( w.x ) * 3.14159 ), sin( fract( w.y ) * 3.14159 ), wv );
			wkAlb *= 0.78 + 0.3 * wf;
			wkN = normalize( wkNw + ( wv > 0.5 ? wkTw : wkBw ) * 0.3 * cos( ( wv > 0.5 ? fract( w.x ) : fract( w.y ) ) * 3.14159 ) );
			wkRough = 0.9;
		} else if ( wkPart > 1.5 && wkPart < 2.5 ) {
			// Rope: twisted strands.
			float tw = sin( vWkUV.x * 40.0 + vWkUV.y * 12.0 );
			wkAlb *= 0.8 + 0.25 * tw;
			wkN = normalize( wkNw + wkTw * 0.4 * cos( vWkUV.x * 40.0 + vWkUV.y * 12.0 ) );
			wkRough = 0.88;
		} else {
			wkRough = 0.82;
		}
		wkAlb = mix( wkAlb, uSandColor * 0.9, 0.18 * uDust * smoothstep( 0.4, 0.9, wkNw.y ) );
		wkSpecK = 0.5;
	}
#endif
// Damp band where the body has just come out of the sand, and contact darkening.
float wkWet = ( 1.0 - smoothstep( 0.0, 2.5, wkHs ) ) * uWet;
wkAlb *= mix( 1.0, 0.62, wkWet );
wkRough = mix( wkRough, 0.4, wkWet * 0.6 );
float wkContact = mix( 0.55, 1.0, smoothstep( 0.0, 2.0, wkHs ) );
wkAO *= wkContact;
if ( uSilhouette > 0.5 ) { wkAlb = vec3( 0.0 ); wkEmit = vec3( 0.0 ); }
diffuseColor.rgb = wkAlb;
`;

const FRAG_ROUGH = /* glsl */ `
float roughnessFactor = clamp( wkRough, 0.3, 0.98 );
`;

const FRAG_NORMAL = /* glsl */ `
{
	vec3 wkNg = wkN;
	if ( ! gl_FrontFacing ) wkNg = - wkNg;
	normal = normalize( mat3( viewMatrix ) * wkNg );
}
`;

const FRAG_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += wkEmit;
`;

const FRAG_AO = /* glsl */ `
{
	reflectedLight.directSpecular *= wkSpecK;
	reflectedLight.indirectDiffuse *= wkAO;
	reflectedLight.indirectSpecular *= wkAO * wkSpecK;
	// Warm bounce from the lit sand below and a soft sky rim, so the shadow side keeps form.
	vec3 wkNW = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
	vec3 wkVv = normalize( cameraPosition - vWkPos );
	float wkDown = clamp( 0.5 - 0.5 * wkNW.y, 0.0, 1.0 );
	float wkSunUp = clamp( uSunDirW.y * 2.5 + 0.15, 0.0, 1.0 );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColW * uSandColor * wkDown * 0.45 * wkSunUp * mix( 0.6, 1.0, wkAO );
	float wkRim = pow( 1.0 - clamp( dot( wkNW, wkVv ), 0.0, 1.0 ), 4.0 ) * clamp( 0.5 + 0.5 * wkNW.y, 0.0, 1.0 );
	reflectedLight.indirectSpecular += uSkyColW * wkRim * 0.07 * wkAO * wkSpecK;
	if ( uSilhouette > 0.5 ) {
		reflectedLight.directDiffuse = vec3( 0.0 );
		reflectedLight.directSpecular = vec3( 0.0 );
		reflectedLight.indirectDiffuse = vec3( 0.0 );
		reflectedLight.indirectSpecular = vec3( 0.0 );
	}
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
 * The desert's own colours (sRGB): warm grey-brown to ochre tan hide, umber grooves, a pale
 * dusty top, a pale smooth belly, dark umber gums and gullet, ivory to amber-brown teeth. No
 * orange, no red.
 */
export const PALETTE = {
  hide: '#5d5448',
  ochre: '#7b6a52',
  umber: '#2f251d',
  dust: '#978a74',
  belly: '#a39580',
  crack: '#2a231c',
  flesh: '#3f322d',
  fleshDeep: '#17110f',
  bone: '#d9cfb4',
  amber: '#8f6a3e',
};
/** @deprecated name kept for the module contract: per-part palettes are now one PALETTE. */
export const PALETTES = { hide: PALETTE };

/**
 * Shared uniforms driven by `wormSystem` (rig numbers) and `wormMesh.update` (light, glow,
 * peristalsis phase), plus the spine texture and the baked hide.
 * @param {THREE.DataTexture} spineTexture
 * @param {{tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture}} tex
 * @returns {Record<string, {value: any}>}
 */
export function createWakerUniforms(spineTexture, tex) {
  const c = (hex) => ({ value: new THREE.Color(hex) });
  return {
    tSpine: { value: spineTexture },
    uDS: { value: SPINE_DS },
    uTime: { value: 0 },
    uPeri: { value: 0 },
    uJaw: { value: 0.05 },
    uJawLow: { value: 0.05 },
    uHeadYaw: { value: 0 },
    uSpeed01: { value: 0 },
    uFlutter: { value: 0.3 },
    /** wormSystem's glow reading (speed, roar flash); folded into uGrooveGlow by the mesh. */
    uGlow: { value: 0.35 },
    uGrooveGlow: { value: 0 },
    uSurge: { value: 0 },
    uDust: { value: 0.85 },
    uWet: { value: 0.4 },
    uSilhouette: { value: 0 },
    uSandColor: { value: new THREE.Color('#c8a474') },
    uTeal: { value: new THREE.Color('#2fd8c0') },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uSunColW: { value: new THREE.Color(1, 1, 1) },
    uSkyColW: { value: new THREE.Color(0.45, 0.55, 0.75) },
    cHide: c(PALETTE.hide),
    cOchre: c(PALETTE.ochre),
    cUmber: c(PALETTE.umber),
    cDust: c(PALETTE.dust),
    cBelly: c(PALETTE.belly),
    cCrack: c(PALETTE.crack),
    cFlesh: c(PALETTE.flesh),
    cFleshDeep: c(PALETTE.fleshDeep),
    cBone: c(PALETTE.bone),
    cAmber: c(PALETTE.amber),
    tHideA: { value: tex.tHideA },
    tHideB: { value: tex.tHideB },
    tDetail: { value: tex.tDetail },
  };
}

/** Shading define per part. */
const SHADE = { hide: 'WK_HIDE', lip: 'WK_LIP', flesh: 'WK_FLESH', tooth: 'WK_TOOTH', rig: 'WK_RIG' };

/**
 * Build one Waker colour material and its shadow-depth twin.
 * @param {'tube'|'lip'|'tooth'|'rigid'} kind  deform path
 * @param {'hide'|'lip'|'flesh'|'tooth'|'rig'} shade  shading path
 * @param {Record<string, {value: any}>} shared  uniforms from createWakerUniforms
 * @param {{pom?: number, side?: THREE.Side, name: string}} opts  pom: groove parallax steps
 * @returns {{ material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial }}
 */
export function createWakerMaterial(kind, shade, shared, opts) {
  const defines = { [SHADE[shade]]: '', WK_POM: String(opts.pom ?? 0) };
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0,
    side: opts.side ?? THREE.FrontSide,
  });
  material.name = `waker-${opts.name}`;
  material.defines = defines;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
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
  material.customProgramCacheKey = () => `waker6-${opts.name}-${material.defines.WK_POM ?? ''}`;

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.name = `waker-${opts.name}-depth`;
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', SPINE_GLSL + DEFORM[kind], 'after');
    vs = patch(vs, '#include <begin_vertex>', DEPTH_AFTER_BEGIN, 'after');
    shader.vertexShader = vs;
  };
  depth.customProgramCacheKey = () => `waker6-${opts.name}-depth`;
  return { material, depth };
}

// ---------------------------------------------------------------------------------------
// GPU bake of the hide masks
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
// Value noise with integer period.
float bkNoise( vec2 p, vec2 per ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	vec2 i1 = i + 1.0;
	i = mod( i, per ); i1 = mod( i1, per );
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
// Worley F1 and F2 with period.
vec2 bkWorley( vec2 p, vec2 per ) {
	vec2 i = floor( p ), f = fract( p );
	float f1 = 8.0, f2 = 8.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec2 g = vec2( float( x ), float( y ) );
		vec2 c = mod( i + g, per );
		vec2 o = bkHash2( c );
		float d = length( g + o - f );
		if ( d < f1 ) { f2 = f1; f1 = d; } else if ( d < f2 ) { f2 = d; }
	}
	return vec2( f1, f2 );
}
`;

// Pass 1: height field of one tileable 8 m square (u around the body, v along it).
// Out: R height, G crack, B pits, A scratches.
const BAKE_HEIGHT = /* glsl */ `
${BAKE_COMMON}
float bkSeg( vec2 p, vec2 a, vec2 b ) {
	vec2 pa = p - a, ba = b - a;
	float h = clamp( dot( pa, ba ) / dot( ba, ba ), 0.0, 1.0 );
	return length( pa - ba * h );
}
void main() {
	vec2 uv = vUv;
	vec2 warp = vec2( bkFbm( uv * 4.0, vec2( 4.0 ), 4 ), bkFbm( uv * 4.0 + 7.3, vec2( 4.0 ), 4 ) ) - 0.5;
	// Long furrows along the body (v), meandering, 0.3 to 0.8 m apart.
	float fx = uv.x * 13.0 + warp.x * 1.6 + 0.8 * bkFbm( vec2( uv.x * 2.0, uv.y * 3.0 ), vec2( 2.0, 3.0 ), 3 );
	float fur = abs( fract( fx ) - 0.5 ) * 2.0;
	float furDepth = 0.5 + 0.5 * bkFbm( vec2( uv.x * 6.0, uv.y * 1.0 ), vec2( 6.0, 1.0 ), 3 );
	float H = 0.45 + 0.24 * smoothstep( 0.0, 0.9, fur ) * furDepth;
	// Elephant-hide wrinkles: two families of sinuous creases crossing the body at about
	// +-35 degrees, broken and of varying depth, so the hide reads as folded leather.
	vec2 w2 = warp * 1.4 + 0.25 * vec2( bkFbm( uv * 9.0 + 2.0, vec2( 9.0 ), 3 ), bkFbm( uv * 9.0 + 5.0, vec2( 9.0 ), 3 ) );
	float la = abs( fract( uv.x * 16.0 + uv.y * 11.0 + w2.x * 3.0 ) - 0.5 ) * 2.0;
	float lb = abs( fract( uv.x * 16.0 - uv.y * 11.0 + w2.y * 3.0 + 0.37 ) - 0.5 ) * 2.0;
	float onA = smoothstep( 0.35, 0.6, bkFbm( uv * vec2( 7.0, 5.0 ) + 21.0, vec2( 7.0, 5.0 ), 3 ) );
	float onB = smoothstep( 0.35, 0.6, bkFbm( uv * vec2( 7.0, 5.0 ) + 33.0, vec2( 7.0, 5.0 ), 3 ) );
	float creaseA = ( 1.0 - smoothstep( 0.0, 0.16, la ) ) * onA;
	float creaseB = ( 1.0 - smoothstep( 0.0, 0.16, lb ) ) * onB;
	// Cushions between the creases.
	H += 0.07 * smoothstep( 0.0, 0.6, min( la, lb ) );
	// Polygonal cracking, 0.3 to 1 m, only in dry weathered patches.
	vec2 wM = bkWorley( vec2( uv.x * 13.0, uv.y * 10.0 ) + warp * 1.3, vec2( 13.0, 10.0 ) );
	float patchy = smoothstep( 0.5, 0.7, bkFbm( uv * 3.0 + 3.1, vec2( 3.0 ), 3 ) );
	float crackM = ( 1.0 - smoothstep( 0.0, 0.035, wM.y - wM.x ) ) * patchy;
	vec2 wm = bkWorley( vec2( uv.x * 30.0, uv.y * 26.0 ) + warp * 1.6, vec2( 30.0, 26.0 ) );
	float crackm = ( 1.0 - smoothstep( 0.0, 0.04, wm.y - wm.x ) ) * patchy * 0.6;
	H -= 0.22 * max( creaseA, creaseB ) + 0.3 * crackM + 0.15 * crackm;
	float crackAll = max( max( creaseA, creaseB ) * 0.55, max( crackM, crackm ) );
	// Pits and scars, gathered in patches.
	float pd = bkFbm( uv * 2.5 + 19.0, vec2( 2.5 ), 3 );
	vec2 wp = bkWorley( uv * vec2( 60.0, 52.0 ), vec2( 60.0, 52.0 ) );
	float pr = 0.05 + 0.14 * bkHash1( floor( uv * vec2( 60.0, 52.0 ) ) ) * smoothstep( 0.45, 0.8, pd );
	float pit = smoothstep( pr, pr * 0.3, wp.x ) * smoothstep( 0.42, 0.6, pd + 0.25 * bkNoise( uv * 14.0, vec2( 14.0 ) ) );
	H -= 0.12 * pit;
	// Scratches along the direction of travel.
	float scr = 0.0;
	for ( int i = 0; i < 48; i ++ ) {
		float fi = float( i );
		vec2 c = vec2( bkHash1( vec2( fi, 1.3 ) ), bkHash1( vec2( fi, 7.1 ) ) );
		float ang = ( bkHash1( vec2( fi, 3.7 ) ) - 0.5 ) * 0.3;
		float len = 0.05 + 0.25 * bkHash1( vec2( fi, 5.9 ) );
		float wdt = 0.0012 + 0.0015 * bkHash1( vec2( fi, 9.2 ) );
		vec2 dir = vec2( sin( ang ), cos( ang ) ) * len * 0.5;
		vec2 q = c + mod( uv - c + 0.5, 1.0 ) - 0.5;
		float dd = bkSeg( q, c - dir, c + dir );
		scr = max( scr, ( 1.0 - smoothstep( wdt * 0.5, wdt, dd ) ) * ( 0.5 + 0.5 * bkHash1( vec2( fi, 2.2 ) ) ) );
	}
	H -= 0.05 * scr;
	float grain = bkFbm( uv * 128.0, vec2( 128.0 ), 3 );
	H += ( grain - 0.5 ) * 0.05;
	gl_FragColor = vec4( H, crackAll, clamp( pit * 0.8 + grain * 0.3, 0.0, 1.0 ), scr );
}
`;

// Pass 2: derived masks. uOut 0 -> tHideA (height, openness, polish, crack), 1 -> tHideB
// (normal xy, pits, macro: a smooth periodic noise for colour and drifts at large scales).
const BAKE_DERIVE = /* glsl */ `
${BAKE_COMMON}
uniform sampler2D tH;
uniform float uTexel;
uniform float uOut;
uniform float uNormalStrength;
float hAt( vec2 p ) { return texture( tH, p ).r; }
void main() {
	vec4 h = texture( tH, vUv );
	float blur = textureLod( tH, vUv, 4.0 ).r;
	float e = uTexel;
	float tl = hAt( vUv + vec2( - e, e ) ), t = hAt( vUv + vec2( 0.0, e ) ), tr = hAt( vUv + vec2( e, e ) );
	float l = hAt( vUv + vec2( - e, 0.0 ) ), r = hAt( vUv + vec2( e, 0.0 ) );
	float bl = hAt( vUv + vec2( - e, - e ) ), b = hAt( vUv + vec2( 0.0, - e ) ), br = hAt( vUv + vec2( e, - e ) );
	float gx = ( tr + 2.0 * r + br ) - ( tl + 2.0 * l + bl );
	float gy = ( tl + 2.0 * t + tr ) - ( bl + 2.0 * b + br );
	vec3 n = normalize( vec3( - gx * uNormalStrength, - gy * uNormalStrength, 1.0 ) );
	float cav = clamp( 0.8 + 4.0 * ( h.r - blur ) - 0.6 * h.g, 0.0, 1.0 );
	float polish = clamp( 4.5 * ( h.r - blur ) - 0.05, 0.0, 1.0 ) * ( 1.0 - h.g );
	float macro = bkFbm( vUv * 3.0, vec2( 3.0 ), 5 );
	if ( uOut < 0.5 ) gl_FragColor = vec4( clamp( h.r, 0.0, 1.0 ), cav, polish, h.g );
	else gl_FragColor = vec4( n.xy * 0.5 + 0.5, h.b, macro );
}
`;

// Micro detail: tileable RG normal, B roughness (grit seen from the saddle).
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
 * Bake the hide mask textures on the GPU. Run once at startup and on a preset change.
 * @param {THREE.WebGLRenderer} renderer
 * @param {number} size  texture size (one tileable HIDE_TILE_M square)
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
  const derive = { tH: { value: rtH.texture }, uTexel: { value: 1 / size }, uOut: { value: 0 }, uNormalStrength: { value: size / 900 } };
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
 * Create every Waker material over one shared uniforms object. Keeps the factory name so
 * `wormSystem` can call `createWormMaterial(ctx)` and pass the result to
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

  const hide = createWakerMaterial('tube', 'hide', uniforms, { name: 'hide', pom: POM_STEPS[preset] });
  const lip = createWakerMaterial('lip', 'lip', uniforms, { name: 'lip' });
  const flesh = createWakerMaterial('rigid', 'flesh', uniforms, { name: 'flesh' });
  const tooth = createWakerMaterial('tooth', 'tooth', uniforms, { name: 'tooth' });
  const rig = createWakerMaterial('rigid', 'rig', uniforms, { name: 'rig', side: THREE.DoubleSide });
  const all = [hide, lip, flesh, tooth, rig];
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
    hide.material.defines.WK_POM = String(POM_STEPS[preset]);
    hide.material.needsUpdate = true;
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
    hide,
    lip,
    flesh,
    tooth,
    rig,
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
 * @typedef {{material: THREE.MeshStandardMaterial, depth: THREE.MeshDepthMaterial}} WakerMat
 * @typedef {Object} WakerMaterials
 * @property {Record<string, {value: any}>} uniforms  shared, see createWakerUniforms
 * @property {Float32Array} spineData   WORM.NODE x 3 x RGBA, written by wormMesh.writeSpine
 * @property {THREE.DataTexture} spineTexture
 * @property {{tHideA: THREE.Texture, tHideB: THREE.Texture, tDetail: THREE.Texture}} textures
 * @property {WakerMat} hide   ringed body
 * @property {WakerMat} lip    the four lips (hide outside, flesh inside)
 * @property {WakerMat} flesh  the gullet
 * @property {WakerMat} tooth  the teeth
 * @property {WakerMat} rig    the Caller's rope-and-strap rig
 * @property {() => void} dispose
 */
