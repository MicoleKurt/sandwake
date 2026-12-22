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
 * - `lip`   the four jaws: three key poses (rest, half, open) blended by the mouth-open
 *           amount (`uJaw`, 0..1; at or below MOUTH_DEAD they rest, parted), then toward
 *           the shut pose, each jaw by its own share (`uShut`, mouth/jawShut.js).
 * - `tooth` instanced teeth on the jaws' rims, along the clefts, on their inner faces and on
 *           down the throat.
 * - `rigid` static spine-space parts: the gullet and the Caller's rig.
 *
 * Frame convention: the spine texture stores forward `f` (toward the snout) and an up hint.
 * The shader derives `r = cross(f, up)` (the animal's right) and `u = cross(r, f)`, and maps
 * spine space `(x, y, +s)` to `(r, u, -f)`: a proper rotation, so authored winding and normals
 * survive the bend.
 * @module worm/wormMaterial
 */
import * as THREE from 'three';
import { SHUT } from './mouth/jawShut.js';
import { WORM, bodyRadiusGLSL } from './wormSim.js';
import { BODY_MAP, BODY_MAP_GLSL, bakeBodyMap } from './hide/bodyMap.js';
import { BAKE_SIZE, HIDE_TILE_M, HIDE_RELIEF_M, HIDE_SLOPE, GRIT_TILE_M, GRIT_SLOPE, bakeHideTextures } from './hide/skinTile.js';
export { BAKE_SIZE, HIDE_TILE_M, bakeHideTextures };

/** Number of spine nodes and their spacing: the simulation's, one source of truth. */
export const SPINE_NODES = WORM.NODE;
export const SPINE_DS = WORM.DS;
/** The head swings into a turn over the first HEAD_YAW_S metres (the head length). */
export const HEAD_YAW_S = WORM.HEAD_LEN;
const f1 = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** Shader tier per preset (WK_Q): how many skin layers a pixel reads. */
export const HIDE_TIER = { low: 0, medium: 1, high: 2, ultra: 3 };

/**
 * Ring-groove parallax steps per preset, used where the rings are not in the geometry (the
 * simpler rings far along the body): none on Low.
 */
export const POM_STEPS = { low: 0, medium: 3, high: 6, ultra: 10 };
/** Relief-march steps through the skin's own cracks, for hide closer than a few tens of metres. */
export const SKIN_STEPS = { low: 0, medium: 0, high: 5, ultra: 9 };

/** Peak emissive strength of the groove glow (times uTeal, at uGrooveGlow = 1): faint. */
export const GROOVE_GLOW = 0.3;
/** Teeth curve toward a point this far down the throat: [nearest arc position, depth beyond]. */
export const TOOTH_AIM = [4, 16];
/**
 * Tooth curvature: the tip is carried toward the throat by TOOTH_CURVE * length * y^TOOTH_CURVE_POW
 * (y 0 at the gum, 1 at the tip): short, thick, recurved teeth.
 */
export const TOOTH_CURVE = 0.6;
export const TOOTH_CURVE_POW = 2.2;
/**
 * Tooth size with the pose parameter t (0 rest .. 1 open). The teeth of the jaws always stand at
 * full size: they are bared shut, too. Throat teeth grow a little as the throat opens.
 */
export const TOOTH_GROW = Object.freeze({ THROAT_MIN: 0.6, THROAT_T: 0.35 });
const smooth01 = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
/**
 * JS twin of the tooth shader's growth: length and radius factors at pose parameter t.
 * @param {number} t @param {boolean} throat
 * @param {number[]} [out]
 */
export function toothGrow(t, throat, out = [0, 0]) {
  const G = TOOTH_GROW;
  const g = throat ? G.THROAT_MIN + (1 - G.THROAT_MIN) * smooth01(0, G.THROAT_T, t) : 1;
  out[0] = g;
  out[1] = 0.6 + 0.4 * g;
  return out;
}
/** Tooth section across the curve as a share of its width along it (wormMesh TOOTH_OVAL). */
export const TOOTH_OVAL_K = 0.78;
/**
 * Cavity light (docs/notes/v2-mouth.md section 4): sky light in the throat falls as
 * 1 / (1 + (m / CAVITY.FALL)^2) with depth m past CAVITY.S0; direct sun reaches down only
 * while it shines in through the opening (gaped gullet radius CAVITY.OPEN_R).
 */
export const CAVITY = Object.freeze({ S0: 0, FALL: 9, OPEN_R: 15 });
/** Gullet rib spacing, metres (wormMesh GULLET_RIB uses the same number). */
export const GULLET_RIB_M = 1.5;

/**
 * Mouth-open amounts (`uJaw`, the sim's `state.jaw`) at or below this are the rest pose: a parted
 * maw with its teeth bared. Shut is a pose of its own (uShut, mouth/jawShut.js).
 * MOUTH_DEAD..1 maps onto rest..open.
 */
export const MOUTH_DEAD = 0.1;

/**
 * Gape: as the jaws swing out the head and throat distend a little with them. ROOT_S: arc
 * position of the jaws' root (full distension from there forward); END_S: where it has faded
 * out; K: radius factor at the root for the rest, half and open poses. Small, because the head is
 * already as wide as the trunk at rest.
 */
export const GAPE = Object.freeze({ ROOT_S: 4, END_S: 50, K: [1, 1.04, 1.1] });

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
 * Muscle wave: how far the rings slide along the body with the swell, metres, and where the
 * slide fades out (over the head, and [none, full] metres either side of the saddle).
 */
export const SLIDE = Object.freeze({ amp: 1.1, IN: [16, 45], SADDLE: [16, 44] });

/**
 * JS twin of the shader's slide: metres along s that the hide at arc s has moved.
 * @param {number} s @param {number} phase uPeri
 */
export function slideAt(s, phase) {
  const w = smooth01(SLIDE.IN[0], SLIDE.IN[1], s) * smooth01(SLIDE.SADDLE[0], SLIDE.SADDLE[1], Math.abs(s - WORM.SADDLE_S)) * (1 - smooth01(350, 405, s));
  return SLIDE.amp * w * Math.cos(2 * Math.PI * (s / SWELL.wave - phase));
}

/** Mip level at which the body map's relief is pushed into the mesh, per preset (about 1 m). */
export const RELIEF_LOD = { low: 1.3, medium: 2.3, high: 3.1, ultra: 2.7 };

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
uniform vec4 uShut;
uniform float uHeadYaw;
uniform float uSpeed01;
uniform float uFlutter;
uniform float uToothFat;
uniform sampler2D tBodyB;
uniform float uReliefLod;
${BODY_MAP_GLSL}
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
// Mouth-open amount -> pose parameter: the rest pose below the dead zone (never closed).
float wkJawT( float j ) { return clamp( ( j - ${f1(MOUTH_DEAD)} ) / ${f1(1 - MOUTH_DEAD)}, 0.0, 1.0 ); }
// Rest radius profile (bodyRadius): rigid parts are authored against it.
${bodyRadiusGLSL('wkRestR')}
// Peristaltic swell (swellAt in JS): faded over the head, around the saddle and at the tail.
float wkSwell( float s ) {
	float sad = 1.0 - exp( - pow( ( s - ${f1(WORM.SADDLE_S)} ) / 22.0, 2.0 ) );
	return 1.0 + ${f1(SWELL.amp)} * sin( 6.28318 * ( s / ${f1(SWELL.wave)} - uPeri ) ) * smoothstep( 20.0, 60.0, s ) * sad * ( 1.0 - smoothstep( 360.0, ${f1(WORM.LENGTH)}, s ) );
}
// The rings slide along the body with the swell (slideAt in JS): they bunch where it is fat
// and stretch where it is thin. Returns (metres along s, strain).
vec2 wkSlide( float s ) {
	float w = smoothstep( ${f1(SLIDE.IN[0])}, ${f1(SLIDE.IN[1])}, s ) * smoothstep( ${f1(SLIDE.SADDLE[0])}, ${f1(SLIDE.SADDLE[1])}, abs( s - ${f1(WORM.SADDLE_S)} ) ) * ( 1.0 - smoothstep( 350.0, 405.0, s ) );
	float ph = 6.28318 * ( s / ${f1(SWELL.wave)} - uPeri );
	return ${f1(SLIDE.amp)} * w * vec2( cos( ph ), - 6.28318 / ${f1(SWELL.wave)} * sin( ph ) );
}
// The head looks into the turn before the body follows. uHeadYaw keeps its spec meaning:
// positive turns the head toward spec +r = cross(up, f), which is -x in this spine space.
float wkHeadYaw( float s ) { return s < ${f1(HEAD_YAW_S)} ? ${HEAD_YAW_SIGN.toFixed(1)} * uHeadYaw * ( ${f1(HEAD_YAW_S)} - s ) * smoothstep( ${f1(HEAD_YAW_S)}, 0.0, s ) : 0.0; }
vec3 wkLag( vec3 a, vec3 b, vec3 c, float t ) {
	return a * ( 1.0 - t ) * ( 1.0 - 2.0 * t ) + b * 4.0 * t * ( 1.0 - t ) + c * t * ( 2.0 * t - 1.0 );
}
// How far a jaw is shut (uShut: top, right, bottom, left; -1 is no jaw), and the way there
// (shutTo in mouth/jawShut.js): the jaws swing round their hinge, so it bows forward.
float wkShutK( float lobe ) { return dot( uShut, step( abs( vec4( 0.0, 1.0, 2.0, 3.0 ) - lobe ), vec4( 0.5 ) ) ); }
// The lower jaw takes its shut shape down in the sand and comes up as one slab (SHUT.LOWER).
float wkLower( float lobe ) { return step( abs( lobe - 2.0 ), 0.5 ); }
float wkFormK( float k, float lobe ) { return mix( k, smoothstep( ${f1(SHUT.LOWER.FORM[0])}, ${f1(SHUT.LOWER.FORM[1])}, k ) + max( 0.0, k - 1.0 ), wkLower( lobe ) ); }
vec3 wkShutTo( vec3 q, vec3 s, float k, float lobe ) {
	float low = wkLower( lobe );
	float hold = low * clamp( ( ${f1(GAPE.ROOT_S - 3.2)} - s.z ) / ${f1(SHUT.LOWER.HOLD)}, 0.0, 1.0 );
	float cap = mix( ${f1(SHUT.LOWER.CAP[0])}, ${f1(SHUT.LOWER.CAP[1])}, smoothstep( ${f1(SHUT.LOWER.GROW[0])}, ${f1(SHUT.LOWER.GROW[1])}, k ) );
	s.y -= hold * ${f1(1 - SHUT.LOWER.JAG)} * max( 0.0, s.y - cap );
	vec3 e = s - q;
	float drop = ${f1(SHUT.LOWER.DROP)} * smoothstep( ${f1(SHUT.LOWER.SINK[0])}, ${f1(SHUT.LOWER.SINK[1])}, k ) * ( 1.0 - smoothstep( ${f1(SHUT.LOWER.RISE[0])}, ${f1(SHUT.LOWER.RISE[1])}, k ) );
	return q + e * wkFormK( k, lobe ) - vec3( 0.0, hold * drop, ( 1.0 - low ) * ${f1(SHUT.ARC)} * k * ( 1.0 - k ) * length( e ) );
}
// Gape (gapeAt in JS): the head and throat distend as the mouth opens.
float wkGape( float s ) {
	float t = wkJawT( max( uJaw, uJawLow ) );
	float k = ${f1(GAPE.K[0])} * ( 1.0 - t ) * ( 1.0 - 2.0 * t ) + ${f1(GAPE.K[1])} * 4.0 * t * ( 1.0 - t ) + ${f1(GAPE.K[2])} * t * ( 2.0 * t - 1.0 );
	k = mix( k, 1.0, clamp( dot( uShut, vec4( 0.25 ) ), 0.0, 1.0 ) );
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
attribute float aArc;
void wkDeform( out vec3 P, out vec3 N ) {
	float s0 = position.z;
	vec2 sl = wkSlide( s0 );
	float s = s0 + sl.x;
	WkFrame fr = wkSpineAt( s );
	float th = position.x;
	vec2 cs = vec2( sin( th ), cos( th ) );
	// Bend: -df/ds points to the centre of the bend. Rings bunch (deeper grooves) on the
	// inside and stretch (shallower) on the outside.
	vec3 dF = ( wkSpineF( s + 3.0 ) - wkSpineF( s - 3.0 ) ) / 6.0;
	float bunch = clamp( - ( dot( dF, fr.r ) * cs.x + dot( dF, fr.u ) * cs.y ) * fr.rad - sl.y, -0.4, 0.4 );
	float belly = smoothstep( 0.2, 0.9, - cs.y );
	float gk = ( 1.0 + 2.0 * bunch ) * ( 1.0 - 0.45 * belly );
	float sc = clamp( s, 0.0, ${f1(WORM.LENGTH)} );
	float rd = fr.rad * wkSwell( sc ) * wkGape( s ) * aRing.w + position.y * gk;
	// The skin's own relief: muscle, folds and furrows, always inward from the crown.
	rd -= textureLod( tBodyB, wkBodyUv( s0, th ), uReliefLod ).b * ${f1(BODY_MAP.RELIEF_M)} * wkReliefW( s0, th ) * aRing.w;
	vec3 q = vec3( cs.x * rd * 1.06 + wkHeadYaw( s ), cs.y * rd * 0.94, s );
	vec3 eA = normalize( vec3( cs.y * 1.06, - cs.x * 0.94, 0.0 ) );
	vec3 eR = normalize( vec3( cs.x / 1.06, cs.y / 0.94, 0.0 ) );
	vec3 nl = normalize( vec3( normal.x, normal.y, normal.z * gk ) );
	P = wkBend( q, fr );
	N = wkBendN( nl.x * eA + nl.y * eR + vec3( 0.0, 0.0, nl.z ), fr );
	vWkT = wkBendN( eA, fr );
	vWkB = wkBendN( vec3( 0.0, 0.0, 1.0 ), fr );
	float rr = wkRestR( sc );
	vWkUV = vec2( th * rr, s0 );
	// Skin coordinates follow the surface down into the grooves, so their walls do not smear.
	vWkM = vec2( th * rr, aArc );
	vWkS = s0;
	vWkSandY = fr.sandY;
	vWkVar = vec4( th, aRing.x, aRing.y, aRing.z );
	vWkDim = vec4( bunch, belly, rr, aRing.w );
	vWkG = aGroove;
}
`,
  // The four jaws: three key poses (position = rest, aMid, aOpen) blended by the jaw.
  // aLip = (dorsal weight, side 0 hide .. 1 flesh, v root..rim, across -1..1).
  lip: /* glsl */ `
attribute vec3 aMid;
attribute vec3 aOpen;
attribute vec3 aNMid;
attribute vec3 aNOpen;
attribute vec4 aShut;
attribute vec3 aNShut;
attribute vec4 aLip;
attribute float aGum;
attribute vec2 aSkin;
void wkDeform( out vec3 P, out vec3 N ) {
	float t = wkJawT( mix( uJawLow, uJaw, aLip.x ) );
	float k = wkShutK( aShut.w );
	vec3 q = wkShutTo( wkLag( position, aMid, aOpen, t ), aShut.xyz, k, aShut.w );
	vec3 n = normalize( mix( wkLag( normal, aNMid, aNOpen, t ), aNShut, wkFormK( k, aShut.w ) ) + vec3( 0.0, 0.0, 1e-4 ) );
	// Around and tail-ward, the same way round as on the body, so its folds carry on unbroken.
	vec3 tg = normalize( cross( n, vec3( 0.0, 0.0, 1.0 ) ) + vec3( 1e-4, 0.0, 0.0 ) );
	float s0 = q.z;
	vec3 qr = q;
	WkFrame fr;
	wkRigid( q, n, tg, fr );
	P = q;
	N = n;
	vWkT = tg;
	vWkB = normalize( cross( tg, n ) );
	vWkUV = uv;
	vWkM = vec2( aSkin.x, ${f1(GAPE.ROOT_S)} - aSkin.y );
	vWkS = s0;
	vWkSandY = fr.sandY;
	vWkVar = aLip;
	vWkDim = vec4( t * ( 1.0 - k ), aGum, k, 0.0 );
	vWkG = vec4( qr, 0.0 );
}
`,
  // Teeth: instanced thick cones (unit radius, unit height along +y). iC0..2 = base point and
  // iD0..2 = axis for the rest, half and open poses; iS = (base radius, length, dorsal weight,
  // seed, + 1 when broken). The shader curves each tooth toward the throat.
  tooth: /* glsl */ `
attribute vec3 iC0;
attribute vec3 iC1;
attribute vec3 iC2;
attribute vec3 iD0;
attribute vec3 iD1;
attribute vec3 iD2;
attribute vec4 iC3;
attribute vec4 iD3;
attribute vec4 iS;
void wkDeform( out vec3 P, out vec3 N ) {
	float t = wkJawT( mix( uJawLow, uJaw, iS.z ) );
	// Shut: iC3 = root and jaw (-1 in the throat), iD3 = axis and share of the length.
	float k = wkShutK( iC3.w );
	vec3 c = wkShutTo( wkLag( iC0, iC1, iC2, t ), iC3.xyz, k, iC3.w );
	// On the way they fold in over the mouth, drawn back and shorter (SWING in mouth/jawShut.js).
	float sw = ( 1.0 - wkLower( iC3.w ) ) * smoothstep( 0.0, 0.3, k ) * ( 1.0 - smoothstep( 0.75, 1.0, k ) );
	float small = 1.0 - 0.98 * wkLower( iC3.w ) * smoothstep( ${f1(SHUT.LOWER.SINK[0])}, ${f1(SHUT.LOWER.SINK[1] / 2)}, k ) * ( 1.0 - smoothstep( ${f1(SHUT.LOWER.TEETH[0])}, ${f1(SHUT.LOWER.TEETH[1])}, k ) );
	k = wkFormK( k, iC3.w );
	vec3 d = mix( wkLag( iD0, iD1, iD2, t ), iD3.xyz, k ) - vec3( c.xy, 0.0 ) * ( sw * ${f1(SHUT.SWING.IN)} / max( length( c.xy ), 1.0 ) );
	d = normalize( d + vec3( 0.0, 0.0, 1e-4 ) );
	c -= d * ( ${f1(SHUT.SWING.SINK)} * sw );
	// Curve toward a point down the throat.
	vec3 g = vec3( 0.0, 0.0, max( c.z, ${f1(TOOTH_AIM[0])} ) + ${f1(TOOTH_AIM[1])} ) - c;
	vec3 bt = normalize( g - d * dot( g, d ) + vec3( 1e-4, 0.0, 0.0 ) );
	vec3 tg = cross( d, bt );
	// The teeth of the jaws are always bared at full size; throat teeth grow a little.
	float throatT = step( length( iD0 - iD2 ), 1e-4 );
	float g1 = mix( 1.0, ${f1(TOOTH_GROW.THROAT_MIN)} + ${f1(1 - TOOTH_GROW.THROAT_MIN)} * smoothstep( 0.0, ${f1(TOOTH_GROW.THROAT_T)}, t ), throatT );
	float len = iS.y * g1 * mix( 1.0, iD3.w, k ) * ( 1.0 - ${f1(SHUT.SWING.SHORT)} * sw ) * small;
	// A share near nothing folds the tooth away, foot and all.
	float rb = iS.x * ( 0.6 + 0.4 * g1 ) * uToothFat * mix( 1.0, min( 1.0, iD3.w * 1.5 ), k ) * small;
	float y = position.y;
	vec2 px = position.xz;
	if ( iS.w >= 1.0 ) {
		// Snapped off: a wide hollow stump with a slanting, splintered edge, never a rounded peg.
		float az = atan( px.y, px.x );
		float last = step( 0.999, y );
		float jag = 0.6 * ( 0.5 + 0.5 * sin( az + iS.w * 31.0 ) ) + 0.4 * abs( sin( az * 2.5 + iS.w * 17.0 ) );
		px *= mix( 1.0, mix( 1.0 - 0.25 * y, 0.1, last ) / max( length( px ), 1e-3 ), smoothstep( 0.1, 0.4, y ) );
		y = mix( y * ( 1.15 - 0.6 * jag * smoothstep( 0.2, 0.7, y ) ), 0.4, last );
	}
	float curve = ${f1(TOOTH_CURVE)};
	// Oval section (narrower across the curve), tip swept toward the throat.
	float ra = rb * ${f1(TOOTH_OVAL_K)};
	float yc = pow( y, ${f1(TOOTH_CURVE_POW)} );
	vec3 q = c + tg * ( px.x * ra ) + bt * ( px.y * rb ) + d * ( y * len ) + bt * ( curve * yc * len );
	vec3 nl = normalize( tg * normal.x / ra + bt * normal.z / rb + d * ( normal.y / len - ${f1(TOOTH_CURVE_POW)} * curve * pow( y, ${f1(TOOTH_CURVE_POW - 1)} ) * normal.z / rb ) );
	float s0 = q.z;
	WkFrame fr;
	wkRigid( q, nl, tg, fr );
	// Teeth of a jaw that lies under the sand stay under it: a tip standing out of the ground with
	// no jaw to be seen would be a loose tooth.
	vec3 root = wkBend( vec3( c.xy, c.z ), fr );
	P = mix( q, root, smoothstep( 0.4, 2.2, fr.sandY - root.y ) );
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

// The skin itself, one function for the body and the lips so the head can never drift from the
// body again. m: metres around and along; `old`: 0..1, how much of the larger, coarser copy.
const SKIN_GLSL = /* glsl */ `
struct WkSkin { vec2 slope; float h; float open; float wear; float crack; float wide; float soft; };
WkSkin wkSkinAt( vec2 m, vec2 dx, vec2 dy, float old ) {
	vec4 a = textureGrad( tHideA, m / ${f1(HIDE_TILE_M)}, dx / ${f1(HIDE_TILE_M)}, dy / ${f1(HIDE_TILE_M)} );
	vec4 b = textureGrad( tHideB, m / ${f1(HIDE_TILE_M)}, dx / ${f1(HIDE_TILE_M)}, dy / ${f1(HIDE_TILE_M)} );
	vec2 sl = ( b.rg - 0.5 ) * ${f1(2 * HIDE_SLOPE)};
#if WK_Q >= 2
	// Older skin: the same cracks 2.7 times larger and turned 23 degrees, in patches. The two
	// together never repeat within sight.
	const mat2 R = mat2( 0.9205, 0.3907, - 0.3907, 0.9205 );
	vec2 m2 = ( R * m ) * 0.0463 + vec2( 0.37, 0.61 );
	vec2 dx2 = ( R * dx ) * 0.0463, dy2 = ( R * dy ) * 0.0463;
	vec4 a2 = textureGrad( tHideA, m2, dx2, dy2 );
	vec4 b2 = textureGrad( tHideB, m2, dx2, dy2 );
	vec2 sl2 = ( b2.rg - 0.5 ) * ${f1(2 * HIDE_SLOPE)} * R;
	float k = smoothstep( 0.4, 0.62, old );
	sl = mix( sl, sl2 + sl * 0.75, k );
	a = mix( a, vec4( a2.r * 0.62 + a.r * 0.38, a2.g * mix( 1.0, a.g, 0.7 ), max( a2.b, a.b * 0.5 ), max( a2.a, a.a * 0.55 ) ), k );
	b = mix( b, b2, k );
#endif
	return WkSkin( sl, a.r, a.g, a.b, a.a, b.b, b.a );
}
`;

const FRAG_PARS = /* glsl */ `
uniform sampler2D tHideA;
uniform sampler2D tHideB;
uniform sampler2D tDetail;
uniform sampler2D tBodyA;
uniform sampler2D tBodyB;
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
uniform vec3 uMouthAxis;
uniform float uLipSand;
uniform float uBank;
uniform float uShed;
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
${BODY_MAP_GLSL}
${SKIN_GLSL}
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
float wkSunK = 1.0;
float wkCav = 1.0;
#if defined( WK_FLESH ) || defined( WK_TOOTH )
	// Cavity light: sky light falls away down the gullet; the sun reaches in only through the
	// opening (the lips' real shadows do the rest).
	{
		float wkM = max( 0.0, vWkS - ${f1(CAVITY.S0)} );
		wkCav = 1.0 / ( 1.0 + wkM * wkM / ${f1(CAVITY.FALL * CAVITY.FALL)} );
		float wkCa = dot( normalize( uSunDirW ), normalize( uMouthAxis + vec3( 0.0, 1e-4, 0.0 ) ) );
		float wkCosA = wkM / sqrt( wkM * wkM + ${f1(CAVITY.OPEN_R * CAVITY.OPEN_R)} );
		wkSunK = mix( 1.0, smoothstep( wkCosA - 0.12, wkCosA + 0.04, wkCa ), smoothstep( 2.0, 6.0, vWkS ) );
	}
#endif
float wkHs = vWkPos.y - vWkSandY;
float wkPx = length( fwidth( vWkPos ) );
#if defined( WK_HIDE ) || defined( WK_LIP )
	// ---- Where on the animal this pixel is -------------------------------------------------
	#ifdef WK_HIDE
		float wkTh = vWkVar.x;
		float wkRc = vWkVar.y;
		float wkGeo = vWkVar.z;
		float wkLr = max( vWkVar.w, 0.5 );
		float wkGw = max( vWkG.x, 0.05 );
		float wkB = vWkG.y;
		float wkD = vWkG.z;
		float wkBunch = vWkDim.x;
		float wkBelly = vWkDim.y;
		vec2 wkBuv = wkBodyUv( vWkS, wkTh );
		vec2 wkM = vWkM;
	#else
		// The jaws wear the body's own skin: arc runs on forward from their root and the angle is
		// the body's, so rings, folds and furrows cross onto them without a border.
		float wkVl = vWkVar.z;
		float wkAc = vWkVar.w;
		float wkTh = vWkUV.x;
		float wkBunch = 0.0;
		float wkBelly = smoothstep( 0.2, 0.9, - cos( wkTh ) ) * 0.6;
		vec2 wkBuv = wkBodyUv( ${f1(GAPE.ROOT_S)} - vWkUV.y, wkTh );
		vec2 wkM = vWkM;
	#endif
	vec4 wkBA = texture( tBodyA, wkBuv );
	vec4 wkBB = texture( tBodyB, wkBuv );
	float wkHold = wkBA.g;
	float wkScar = wkBB.a;
	float wkDors = cos( wkTh );

	// ---- Ring grooves ----------------------------------------------------------------------
		#ifdef WK_LIP
			// The body's rings run on over the jaws: uneven, wandering, drawn here by shading.
			float wkRy = vWkUV.y;
			float wkLr = 3.1;
			float wkGw = 0.24;
			// Folded across the shut front they would nest into carved arches: there they fade.
			float wkShutF = clamp( vWkDim.z, 0.0, 1.0 ) * smoothstep( 7.0, 11.0, vWkUV.y );
			float wkB = 0.3 * ( 1.0 - 0.9 * wkShutF );
			float wkD = ( 0.34 + 0.5 * wkBA.a ) * ( 1.0 - 0.9 * wkShutF );
			float wkGeo = 0.0;
			float wkRc = 40.0 - ( wkRy + ( 0.9 * sin( wkRy * 0.83 + 1.0 ) + 0.5 * sin( wkTh * 5.0 + 0.7 ) + 0.28 * sin( wkTh * 13.0 + wkRy ) ) * smoothstep( 0.0, 2.5, wkRy ) ) / wkLr;
		#endif
		float wkRid = floor( wkRc );
		// Pixel footprint along the body, metres: grooves resolve, then fade to their average.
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
		// Ragged groove lips: the edge wanders with the skin on both sides of it.
		float wkRag = 0.9 * ( wkBA.a - 0.5 ) + 0.7 * ( wkHold - 0.5 );
		float wkEdge = min( wkPh, 1.0 - wkPh );
		float wkDg = wkEdge * wkLr * ( 1.0 + 0.8 * wkRag * wkAa );
		float wkDeepK = clamp( wkD / min( 0.7, 0.2 * wkLr ), 0.12, 1.2 );
		float wkAaR = 1.0 - smoothstep( 0.22, 0.55, fwidth( wkRc ) );
		// The band darkens and gathers grime toward its groove, long after the groove itself is
		// thinner than a pixel.
		float wkBand = ( 1.0 - smoothstep( 0.0, 0.34, wkEdge + 0.12 * wkRag ) ) * wkAaR * min( wkDeepK, 1.0 );
		float wkGmAvg = clamp( 1.3 * wkGw / ( 0.5 * wkLr ), 0.0, 1.0 ) * 0.5;
		float wkGm = mix( wkGmAvg, 1.0 - smoothstep( 0.15 * wkGw, wkGw * 1.35, wkDg ), wkAa ) * min( wkDeepK, 1.0 );
		float wkFloor = mix( wkGmAvg * 0.4, 1.0 - smoothstep( 0.0, wkGw * 0.7, wkDg ), wkAa ) * min( wkDeepK, 1.0 );
		float wkCrown = smoothstep( 0.12, 0.36, wkEdge );
		// Analytic ring relief where the geometry has none.
		float wkWall = 1.0 - smoothstep( wkGw * 0.3, wkGw * 1.3, wkDg );
		vec3 wkXd = ( wkPh < 0.5 ? 1.0 : - 1.0 ) * wkBw;
		wkN = normalize( wkNw - wkXd * ( 1.0 - wkGeo ) * wkAa * ( wkWall * 1.1 * wkDeepK + 0.2 * abs( cos( 3.14159 * wkPh ) ) ) );

	// ---- Skin ------------------------------------------------------------------------------
	vec2 wkDx = dFdx( wkM ), wkDy = dFdy( wkM );
	#ifdef WK_LIP
		// Torn rim and gum: the hide's coordinates would be dragged out over the breaks like the
		// grain of cut wood, so there the skin is laid flat on along the nearest axis instead.
		{
			vec3 gx = dFdx( vWkG.xyz ), gy = dFdy( vWkG.xyz );
			vec3 gn = abs( cross( gx, gy ) );
			// Folded across the front the hide would smear the same way: past half shut, flat on too.
			if ( vWkVar.y > 0.05 || ( vWkDim.z > 0.5 && gn.z > 0.9 * max( gn.x, gn.y ) ) ) {
				if ( gn.z > max( gn.x, gn.y ) ) { wkM = vWkG.xy; wkDx = gx.xy; wkDy = gy.xy; }
				else if ( gn.x > gn.y ) { wkM = vWkG.yz; wkDx = gx.yz; wkDy = gy.yz; }
				else { wkM = vWkG.xz; wkDx = gx.xz; wkDy = gy.xz; }
			}
		}
	#endif
	// Directions of the skin coordinates on the surface: around and along on the body; on the
	// lips they turn with the lobe, so they come from the pixel itself.
	vec3 wkTk = wkTw, wkBk = wkBw;
	#ifdef WK_LIP
	{
		vec3 p1 = cross( dFdy( vWkPos ), wkNw ), p2 = cross( wkNw, dFdx( vWkPos ) );
		wkTk = p1 * wkDx.x + p2 * wkDy.x;
		wkBk = p1 * wkDx.y + p2 * wkDy.y;
		float im = inversesqrt( max( max( dot( wkTk, wkTk ), dot( wkBk, wkBk ) ), 1e-20 ) );
		wkTk *= im;
		wkBk *= im;
	}
	#endif
	float wkSunSkin = 1.0;
	// Not on walls seen edge-on: the march would smear there.
	float wkClose = ( 1.0 - smoothstep( 0.012, 0.028, wkPx ) ) * smoothstep( 0.1, 0.38, dot( wkV, wkNw ) );
	#ifdef WK_LIP
		wkClose *= 1.0 - smoothstep( 0.02, 0.2, vWkVar.y );
	#endif
	#if WK_SKIN > 0
	if ( wkClose > 0.01 ) {
		// Relief march through the cracks, then a look toward the sun from the point it hit.
		vec3 vt = vec3( dot( wkV, wkTk ), dot( wkV, wkBk ), max( dot( wkV, wkN ), 0.22 ) );
		vec2 stp = - vt.xy / vt.z * ${f1(HIDE_RELIEF_M)} / float( WK_SKIN ) * wkClose;
		float lay = 1.0, hh = 1.0, prev = 1.0;
		vec2 mm = wkM;
		#define WK_HGT( q ) textureGrad( tHideA, ( q ) / ${f1(HIDE_TILE_M)}, wkDx / ${f1(HIDE_TILE_M)}, wkDy / ${f1(HIDE_TILE_M)} ).r
		for ( int i = 0; i < WK_SKIN; i ++ ) {
			hh = WK_HGT( mm );
			if ( hh >= lay ) break;
			prev = lay - hh;
			lay -= 1.0 / float( WK_SKIN );
			mm += stp;
		}
		float over = max( hh - lay, 0.0 );
		mm -= stp * clamp( over / max( over + prev, 1e-3 ), 0.0, 1.0 ) * step( 1e-4, over );
		wkM = mm;
		float h0 = WK_HGT( wkM );
		vec3 lt = vec3( dot( uSunDirW, wkTk ), dot( uSunDirW, wkBk ), dot( uSunDirW, wkN ) );
		if ( lt.z > 0.02 ) {
			vec2 ls = lt.xy / max( lt.z, 0.12 ) * ${f1(HIDE_RELIEF_M)};
			float occ = max( WK_HGT( wkM + ls * 0.10 ) - h0 - 0.10, 0.8 * ( WK_HGT( wkM + ls * 0.28 ) - h0 - 0.28 ) );
			wkSunSkin = 1.0 - 0.75 * smoothstep( 0.0, 0.16, occ ) * wkClose;
		}
	}
	#endif
	WkSkin sk = wkSkinAt( wkM, wkDx, wkDy, wkBA.a + 0.25 * ( wkHold - 0.5 ) );
	// Grit: pores on bare skin, grains where sand lies.
	float wkNear = 1.0 - smoothstep( 0.004, 0.026, wkPx );
	vec4 wkD4 = vec4( 0.5, 0.5, 0.0, 0.0 );
	if ( wkNear > 0.01 ) wkD4 = textureGrad( tDetail, wkM / ${f1(GRIT_TILE_M)}, wkDx / ${f1(GRIT_TILE_M)}, wkDy / ${f1(GRIT_TILE_M)} );

	// Folds bunch on the inside of a bend and flatten on the outside.
	float wkFoldK = 1.0 + 1.6 * max( wkBunch, 0.0 ) - 0.7 * max( - wkBunch, 0.0 );
	float wkFold = 1.0 - smoothstep( 0.0, 0.42, wkBA.r );
	float wkFoldC = 1.0 - smoothstep( 0.0, 0.16, wkBA.r );
	#ifdef WK_LIP
		wkFold *= 1.0 - 0.7 * wkShutF;
		wkFoldC *= 1.0 - 0.7 * wkShutF;
	#endif
	vec2 wkBs = ( wkBB.rg - 0.5 ) * ${f1(2 * BODY_MAP.SLOPE)} * wkFoldK;
	#ifdef WK_LIP
		// The body map is laid on the outside only: on the rim and the gum it would smear.
		{
			float wkOut = 1.0 - smoothstep( 0.02, 0.3, vWkVar.y );
			wkFold *= wkOut;
			wkFoldC *= wkOut;
			wkBs *= wkOut;
			wkGm *= wkOut;
			wkFloor *= wkOut;
			wkBand *= wkOut;
			wkN = normalize( mix( wkNw, wkN, wkOut ) );
		}
	#endif
	float wkSkK = ( 1.0 - 0.75 * wkScar ) * ( 1.0 - 0.45 * wkBelly ) * mix( 1.0, 0.72, wkGm );
	vec2 wkSl = sk.slope * wkSkK * ( 1.0 + 0.5 * max( wkBunch, 0.0 ) );
	wkSl += ( wkD4.rg - 0.5 ) * ${f1(2 * GRIT_SLOPE)} * 0.85 * wkNear * ( 1.0 - 0.5 * sk.wear );
	vec3 wkNb = wkN;
	wkN = normalize( wkN - wkTw * wkBs.x - wkBw * wkBs.y - wkTk * wkSl.x - wkBk * wkSl.y );
	// Which way the ground this skin offers faces: sand and dust settle by it.
	float wkUp = normalize( wkNb - wkTw * wkBs.x - wkBw * wkBs.y ).y;

	// ---- Colour, roughness -------------------------------------------------------------------
	float wkCrack = sk.crack * wkSkK;
	float wkWear = sk.wear * wkCrown * ( 0.35 + 0.65 * wkBA.b ) * ( 1.0 - 0.6 * wkFold );
	float wkZone = wkBA.a + 0.35 * ( sk.soft - 0.5 );
	wkAlb = mix( cHide, cOchre, smoothstep( 0.32, 0.8, wkZone ) );
	// Old grime in broad patches, darker where the skin holds sand and never gets rubbed.
	wkAlb *= mix( 0.56, 1.1, smoothstep( 0.34, 0.64, 0.5 * wkBA.b + 0.5 * wkBA.a + 0.3 * ( sk.soft - 0.5 ) ) );
	// Grime in every hollow, so the cracks sit in dark skin instead of being drawn on it.
	wkAlb *= ( 0.62 + 0.5 * sk.h ) * mix( 0.62, 1.0, sk.open );
	wkAlb = mix( wkAlb, cBelly * ( 0.8 + 0.25 * sk.h ), wkBelly * 0.55 );
	// Healed scars: smooth, paler, a little warm.
	wkAlb = mix( wkAlb, cDust * 0.95, wkScar * 0.55 );
	// Rubbed high spots are pale; open cracks go to the dark of the flesh under the skin.
	wkAlb = mix( wkAlb, cDust * 1.06, wkWear * 0.42 );
	wkAlb = mix( wkAlb, cCrack, wkCrack * ( 0.4 + 0.3 * sk.wide ) );
	wkAlb *= 1.0 - 0.45 * wkD4.b * wkNear * ( 1.0 - wkCrack );
	wkAlb = mix( wkAlb, cUmber, 0.62 * wkFoldC + 0.28 * wkFold * ( 1.0 - wkFoldC ) );
	wkAlb *= 1.0 - 0.34 * wkBand;
	// Dust on everything that faces up, thicker where the skin holds it.
	float wkTop = smoothstep( 0.18, 0.92, wkUp ) * ( 1.0 - wkBelly );
	vec3 wkDustC = mix( cDust, uSandColor, 0.25 );
	wkAlb = mix( wkAlb, wkDustC * ( 0.88 + 0.12 * sk.h ), wkTop * ( 0.1 + 0.62 * wkHold ) * uDust * ( 1.0 - 0.75 * wkCrack ) );
	wkAlb = mix( wkAlb, cUmber, wkGm * 0.88 );
	wkRough = mix( 0.82, 0.58, wkWear ) - 0.1 * wkBelly - 0.16 * wkScar + 0.12 * max( wkCrack, wkGm ) + 0.05 * wkTop;
	wkAO = sk.open * ( 1.0 - 0.45 * wkCrack ) * ( 1.0 - 0.5 * wkFoldC ) * ( 1.0 - 0.22 * wkFold ) * ( 1.0 - 0.72 * wkGm ) * ( 1.0 - 0.25 * wkBand ) * ( 1.0 - 0.2 * wkBB.b );
	wkSpecK = mix( 0.3, 0.75, max( wkWear, 0.5 * wkScar ) );
	wkSunK = wkSunSkin;

	// ---- Sand --------------------------------------------------------------------------------
	// It lies in the wide cracks, in the folds and in drifts over the back, and it fills the
	// ring grooves unevenly: a quarter of their length stands empty and dark, a quarter is full
	// to the lip and spills over.
	float wkSettle = smoothstep( 0.3, 0.75, wkUp );
	float wkFill = smoothstep( 0.46, 0.8, wkHold + 0.3 * wkRag );
	float wkSandG = smoothstep( 0.5, 0.9, wkFloor + 0.55 * wkGm * wkFill + 0.35 * wkFill - 0.2 ) * wkFill * smoothstep( -0.15, 0.4, wkDors ) * smoothstep( 0.05, 0.5, wkNw.y );
	wkSandG *= step( 0.001, wkGm );
	float wkSandC = sk.wide * smoothstep( 0.4, 0.66, wkHold + 0.2 * ( sk.soft - 0.5 ) ) * smoothstep( 0.35, 0.8, wkUp );
	float wkDrift = smoothstep( 0.8, 0.95, wkHold + 0.2 * wkFold + 0.16 * wkGm - 0.3 * ( sk.h - 0.7 ) ) * smoothstep( 0.55, 0.9, wkUp );
	float wkSandF = wkFoldC * smoothstep( 0.45, 0.72, wkHold ) * wkSettle;
	float wkSand = clamp( max( max( wkSandG, 0.85 * wkSandC ), max( wkDrift, wkSandF ) ), 0.0, 1.0 ) * min( 1.0, 1.25 * uDust ) * ( 1.0 - 0.8 * wkBelly );
	float wkGrainK = ( 0.84 + 0.42 * wkD4.a * wkNear ) * ( 0.93 + 0.14 * sk.soft );
	float wkSunk = max( wkGm, wkFoldC * 0.6 );
	wkAlb = mix( wkAlb, uSandColor * mix( 0.9, 0.56, wkSunk ) * wkGrainK, wkSand );
	wkRough = mix( wkRough, 0.95, wkSand );
	wkN = normalize( mix( wkN, normalize( wkNb - 0.6 * ( wkTw * wkBs.x + wkBw * wkBs.y ) ), wkSand * 0.7 ) );
	wkAO = mix( wkAO, mix( 0.95, 0.5, wkSunk ), wkSand );
	wkSpecK = mix( wkSpecK, 0.3, wkSand );
	wkSunK = mix( wkSunK, 1.0, wkSand );
	#ifdef WK_HIDE
		// Identity: faint teal light from deep inside some of the flank grooves, in broken
		// lengths, soft up the wall: a glow from within, never a stripe.
		float wkPatch = smoothstep( 0.52, 0.74, wkBA.a + 0.35 * ( wkBA.b - 0.5 ) - 0.12 );
		float wkDeep = mix( wkGmAvg * 0.25, exp( - wkDg * wkDg / ( 1.6 * wkGw * wkGw ) ), wkAa ) * wkPatch * smoothstep( 0.5, 0.9, wkDeepK );
		float wkFlank = smoothstep( 0.3, 0.8, abs( sin( wkTh ) ) ) * ( 1.0 - 0.6 * wkBelly );
		float wkPulse = 0.75 + 0.25 * sin( vWkS * 0.105 - uPeri * 6.28318 );
		wkEmit = uTeal * uGrooveGlow * ${f1(GROOVE_GLOW)} * wkFlank * ( 1.0 - 0.9 * wkSand ) * wkPulse * wkDeep;
	#endif
#endif
#ifdef WK_LIP
	{
		float wkSf = smoothstep( 0.3, 0.9, vWkVar.y );
		float wkVg = vWkVar.z;
		float wkGr = vWkDim.y;
		// Hide: worn callus where the jaws meet the sand, and a dry rim torn into flaps and splits.
		float wkCal = smoothstep( 0.35, -0.35, wkDors ) * smoothstep( 0.35, 0.9, wkVg );
		wkAlb = mix( wkAlb, cDust * ( 0.7 + 0.4 * sk.h ), 0.4 * wkCal * ( 1.0 - wkGm ) * sk.open );
		float wkEdg = max( smoothstep( 0.8, 1.0, abs( wkAc ) ) * smoothstep( 0.16, 0.24, wkVg ), smoothstep( 0.8, 1.0, wkVg ) );
		float wkTorn = wkEdg * smoothstep( 0.42, 0.62, 0.55 * ( 1.0 - sk.h ) + 0.45 * wkBA.a + 0.25 * sk.crack );
		wkAlb = mix( wkAlb, cCrack, 0.72 * wkTorn );
		wkAO *= 1.0 - 0.45 * wkTorn;
		// Sand clings to it where the skin holds sand and faces up, and pours off as it opens.
		float wkLs = uLipSand * ( 1.0 - wkSf ) * smoothstep( 0.42, 0.8, wkHold + 0.25 * wkFold ) * smoothstep( 0.1, 0.75, wkUp );
		wkAlb = mix( wkAlb, uSandColor * 0.86 * wkGrainK, wkLs * 0.85 );
		wkRough = max( mix( wkRough, 0.95, wkLs ), 0.78 );
		wkSpecK = min( mix( wkSpecK, 0.3, wkLs ), 0.35 );
		// Inside: thick, dry, torn gum, a raised ridge under every row of teeth (aGum, the
		// continuous row index), going back to cracked hide at the rim. Dark brown, never wet.
		float wkRidge = smoothstep( -0.2, 0.9, cos( 6.28318 * wkGr ) );
		float wkEdgeN = 0.06 * ( sk.soft - 0.5 ) + 0.05 * ( wkBA.a - 0.5 );
		float wkDry = smoothstep( 0.86, 0.97, wkVg + wkEdgeN );
		vec3 wkFl = mix( cFleshDeep, cFlesh, 0.35 + 0.65 * wkRidge ) * ( 0.55 + 0.6 * sk.h );
		wkFl = mix( wkFl, cCrack * 0.5, 0.8 * sk.crack );
		wkFl = mix( wkFl, wkAlb * 0.8, 0.8 * wkDry );
		// Sand caught between the teeth: it lies on the gum of the lower jaw and in every hollow.
		float wkCaught = smoothstep( 0.45, 0.72, 0.5 * wkHold + 0.35 * ( 1.0 - wkRidge ) + 0.25 * ( 1.0 - sk.h ) + 0.45 * smoothstep( 0.1, 0.8, wkNw.y ) - 0.1 ) * smoothstep( 0.05, 0.5, wkVg );
		wkFl = mix( wkFl, uSandColor * 0.6 * wkGrainK, wkCaught * ( 0.35 + 0.5 * uLipSand ) );
		wkAlb = mix( wkAlb, wkFl, wkSf );
		wkRough = mix( wkRough, 0.88, wkSf );
		vec3 wkNf = normalize( wkNw - wkBw * 0.35 * sin( 6.28318 * wkGr ) * ( 1.0 - wkDry ) - ( wkTk * sk.slope.x + wkBk * sk.slope.y ) * 0.8 );
		wkN = normalize( mix( wkN, wkNf, wkSf ) );
		float wkDeepL = mix( 0.12, 1.0, smoothstep( 0.0, 0.85, wkVg ) );
		wkAO = mix( wkAO, mix( 0.5 + 0.5 * wkRidge, sk.open, wkDry ) * wkDeepL * mix( 0.7, 1.0, vWkDim.x ), wkSf );
		// Shut, what shows of the inside lies deep in the seams between the slabs: dark, broken lines.
		float wkSeam = clamp( vWkDim.z, 0.0, 1.0 ) * smoothstep( 0.25, 0.7, vWkVar.y );
		wkAlb *= 1.0 - 0.72 * wkSeam * wkSeam;
		wkAO *= 1.0 - 0.5 * wkSeam * wkSeam;
		wkSpecK = mix( wkSpecK, 0.2, wkSf );
	}
#endif
#ifdef WK_FLESH
	// Gullet: dark and ribbed, falling away to black, with a faint teal glow far down.
	{
		float wkDepth = clamp( vWkVar.z, 0.0, 1.0 );
		float wkDark = 1.0 - smoothstep( 0.0, 0.55, wkDepth );
		float wkRibS = vWkS + 0.5 * sin( vWkUV.x * 0.13 + 0.6 ) + 0.4 * sin( vWkUV.x * 0.31 + vWkS * 0.21 );
		float wkRib = sin( wkRibS * 6.28318 / ${f1(GULLET_RIB_M)} );
		wkAlb = mix( cFlesh, cFleshDeep, 0.6 + 0.4 * wkRib ) * ( 0.04 + 0.96 * wkDark * wkDark );
		wkN = normalize( wkNw + wkBw * 0.55 * cos( wkRibS * 6.28318 / ${f1(GULLET_RIB_M)} ) );
		wkAO = ( 0.03 + 0.5 * wkDark * wkDark ) * ( 0.75 + 0.25 * wkRib );
		if ( vWkVar.x > 0.5 ) { wkAlb = vec3( 0.004 ); wkAO = 0.02; }
		// Dull leather with the faintest damp sheen moving along the ribs.
		float wkWetT = 1.0 - smoothstep( 0.0, 0.33, wkDepth );
		wkRough = mix( 0.8, 0.62, wkWetT );
		float wkSheen = 0.5 + 0.5 * sin( vWkS * 1.3 - uTime * 0.9 + vWkUV.x * 0.21 );
		wkSpecK = mix( 0.2, 0.4, wkWetT ) * ( 0.6 + 0.6 * wkSheen ) * wkDark;
		wkAO *= wkCav;
		float wkDeepG = smoothstep( 0.5, 1.0, wkDepth );
		wkEmit = uTeal * ( 0.008 + 0.06 * uGrooveGlow ) * wkDeepG * wkDeepG * ( 0.7 + 0.3 * wkRib );
	}
#endif
#ifdef WK_TOOTH
	// Teeth: thick and opaque, ivory to amber-brown, darker worn tips, sand-stained bases.
	{
		vec4 wkTA = texture( tHideA, vWkUV / 2.6 );
		float wkY = vWkVar.x;
		float wkSeed = fract( vWkVar.y );
		float wkBroken = step( 1.0, vWkVar.y );
		vec3 wkIv = mix( cBone * 0.78, cAmber * 0.9, 0.18 + 0.72 * smoothstep( 0.15, 0.95, wkSeed ) );
		// Old: brown toward the root, stained in streaks.
		wkIv = mix( cAmber * 0.55, wkIv, smoothstep( 0.0, 0.62, wkY + 0.35 * ( wkTA.g - 0.5 ) ) );
		wkAlb = wkIv * ( 0.7 + 0.4 * wkTA.r );
		// Growth lines along the tooth and fine cracks.
		wkAlb *= 0.92 + 0.08 * sin( wkY * 23.0 + wkSeed * 40.0 );
		wkAlb = mix( wkAlb, cCrack, wkTA.a * 0.5 );
		// Worn tip (top 45%), darker; a broken tooth's stump is darker still.
		float wkTip = smoothstep( mix( 0.55, 0.2, wkBroken ), 1.0, wkY );
		wkAlb = mix( wkAlb, cAmber * 0.4, wkTip * 0.8 );
		// Sand-stained base (bottom 30%) and a dark contact band at the gum.
		wkAlb = mix( wkAlb, uSandColor * 0.62, ( 1.0 - smoothstep( 0.05, 0.42, wkY + 0.3 * ( wkTA.g - 0.5 ) ) ) * 0.75 );
		wkAlb *= mix( 0.45, 1.0, smoothstep( 0.0, 0.08, wkY ) );
		wkRough = mix( 0.62, 0.82, wkTA.g ) + 0.12 * wkTip;
		wkAO = mix( 0.3, 1.0, smoothstep( 0.0, 0.5, wkY ) ) * mix( 0.35, 1.0, smoothstep( 0.0, 0.1, wkY ) ) * wkCav;
		// Lobe teeth sit in a cup: a mild cavity term by depth toward the hinge (the gullet's
		// own falloff takes over past it).
		wkAO *= mix( 0.62, 1.0, smoothstep( 4.0, -12.0, vWkS ) );
		// At night pale enamel would read self-lit against the dark hide: damp it.
		wkAlb *= mix( 0.5, 1.0, smoothstep( -0.08, 0.2, normalize( uSunDirW ).y ) );
		wkSpecK = 0.5;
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
// Where it leaves the ground: a damp dark band, sand clinging above it with a ragged top and
// runs sliding back down, and less sky.
#if defined( WK_HIDE ) || defined( WK_LIP )
{
	float wkLine = wkHs - uBank;
	float wkCl = 0.5 + 2.6 * wkHold + 1.2 * ( sk.soft - 0.5 );
	// The film ends in tongues: it stays longest in hollows, cracks and grooves.
	wkCl *= 0.35 + 0.9 * ( 1.0 - sk.h ) + 0.5 * wkGm + 0.5 * wkFold;
	float wkFilm = ( 1.0 - smoothstep( 0.1 * wkCl, wkCl, wkLine ) ) * uWet;
	float wkDamp = ( 1.0 - smoothstep( 0.15, 0.5 + 0.7 * wkHold, wkLine ) ) * uWet;
	wkAlb = mix( wkAlb, mix( uSandColor, cDust, 0.4 ) * 0.66, wkFilm * ( 0.25 + 0.5 * smoothstep( 0.35, 0.75, wkHold + 0.5 * ( 1.0 - sk.h ) ) ) );
	wkRough = mix( wkRough, 0.93, wkFilm );
	wkAlb *= 1.0 - 0.38 * wkDamp;
	wkRough = mix( wkRough, 0.62, wkDamp * 0.7 );
	wkAO *= mix( 0.45, 1.0, smoothstep( -0.2, 3.2, wkLine ) );
	// Fresh out of the sand: sheets of it run off the back and down the flanks (uShed).
	if ( uShed > 0.01 ) {
		float wkRun = texture( tHideB, vec2( vWkS / 9.0, wkTh * 0.55 + sign( wkTh ) * -0.22 * uTime ) ).a;
		wkRun = smoothstep( 0.56, 0.7, wkRun + 0.2 * ( wkHold - 0.5 ) ) * uShed * ( 1.0 - 0.7 * wkBelly );
		wkAlb = mix( wkAlb, uSandColor * 0.9, wkRun * 0.8 );
		wkRough = mix( wkRough, 0.95, wkRun );
	}
}
#else
{
	float wkWet = ( 1.0 - smoothstep( 0.0, 2.5, wkHs ) ) * uWet;
	wkAlb *= mix( 1.0, 0.62, wkWet );
	wkRough = mix( wkRough, 0.4, wkWet * 0.6 );
	wkAO *= mix( 0.55, 1.0, smoothstep( 0.0, 2.0, wkHs ) );
}
#endif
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
	reflectedLight.directSpecular *= wkSpecK * wkSunK;
	reflectedLight.directDiffuse *= wkSunK;
	reflectedLight.indirectDiffuse *= wkAO;
	reflectedLight.indirectSpecular *= wkAO * wkSpecK;
	// Warm bounce from the lit sand below and a soft sky rim, so the shadow side keeps form.
	vec3 wkNW = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
	vec3 wkVv = normalize( cameraPosition - vWkPos );
	float wkDown = clamp( 0.5 - 0.5 * wkNW.y, 0.0, 1.0 );
	float wkSunUp = clamp( uSunDirW.y * 2.5 + 0.15, 0.0, 1.0 );
	vec3 wkBounce = mix( uSandColor, vec3( dot( uSandColor, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.65 );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColW * wkBounce * wkDown * 0.4 * wkSunUp * mix( 0.6, 1.0, wkAO );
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
  hide: '#6d6153',
  ochre: '#8a745c',
  umber: '#33281f',
  dust: '#b09c80',
  belly: '#ab987c',
  crack: '#352a21',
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
    /** How far each jaw is shut, 0..1 (top, right, bottom, left; mouth/jawShut.js). */
    uShut: { value: new THREE.Vector4(0, 0, 0, 0) },
    uHeadYaw: { value: 0 },
    uSpeed01: { value: 0 },
    uFlutter: { value: 0.3 },
    /** Far teeth are drawn fatter so they still read (mouth/mouthLod.js). */
    uToothFat: { value: 1 },
    /** Sand coat on the lips, 1 just surfaced .. 0 poured off (wormSystem). */
    uLipSand: { value: 1 },
    /** World direction the mouth faces (spine node 0 forward; wormMesh.update). */
    uMouthAxis: { value: new THREE.Vector3(0, 0, 1) },
    /** wormSystem's glow reading (speed, roar flash); folded into uGrooveGlow by the mesh. */
    uGlow: { value: 0.35 },
    uGrooveGlow: { value: 0 },
    uSurge: { value: 0 },
    uDust: { value: 0.85 },
    uWet: { value: 0.4 },
    /** Height of the sand bank leaning on the flanks, metres (wormFurrow.js). */
    uBank: { value: 0 },
    /** Sand running off the hide, 1 just surfaced .. 0 (wormFx). */
    uShed: { value: 0 },
    uReliefLod: { value: 3 },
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
    tBodyA: { value: tex.tBodyA },
    tBodyB: { value: tex.tBodyB },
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
  const defines = { [SHADE[shade]]: '', WK_POM: String(opts.pom ?? 0), WK_Q: String(opts.tier ?? 1), WK_SKIN: String(opts.skin ?? 0) };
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
  material.customProgramCacheKey = () => `waker19-${opts.name}-${material.defines.WK_POM}-${material.defines.WK_Q}-${material.defines.WK_SKIN}`;

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.name = `waker-${opts.name}-depth`;
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    let vs = shader.vertexShader;
    vs = patch(vs, '#include <common>', SPINE_GLSL + DEFORM[kind], 'after');
    vs = patch(vs, '#include <begin_vertex>', DEPTH_AFTER_BEGIN, 'after');
    shader.vertexShader = vs;
  };
  depth.customProgramCacheKey = () => `waker19-${opts.name}-depth`;
  return { material, depth };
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
  const bake = (p) => {
    const tile = bakeHideTextures(ctx.renderer, p);
    const body = bakeBodyMap(ctx.renderer, p);
    return {
      ...tile,
      tBodyA: body.tBodyA,
      tBodyB: body.tBodyB,
      dispose() {
        tile.dispose();
        body.dispose();
      },
    };
  };
  let bakedFor = preset;
  let baked = bake(preset);
  const spineData = new Float32Array(SPINE_NODES * 3 * 4);
  const spineTexture = new THREE.DataTexture(spineData, SPINE_NODES, 3, THREE.RGBAFormat, THREE.FloatType);
  spineTexture.minFilter = THREE.NearestFilter;
  spineTexture.magFilter = THREE.NearestFilter;
  spineTexture.generateMipmaps = false;
  spineTexture.needsUpdate = true;
  const uniforms = createWakerUniforms(spineTexture, baked);
  uniforms.uReliefLod.value = RELIEF_LOD[preset];

  const hide = createWakerMaterial('tube', 'hide', uniforms, { name: 'hide', pom: POM_STEPS[preset], tier: HIDE_TIER[preset], skin: SKIN_STEPS[preset] });
  const lip = createWakerMaterial('lip', 'lip', uniforms, { name: 'lip', tier: HIDE_TIER[preset] });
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
    uniforms.uReliefLod.value = RELIEF_LOD[preset];
    hide.material.defines.WK_POM = String(POM_STEPS[preset]);
    hide.material.defines.WK_SKIN = String(SKIN_STEPS[preset]);
    for (const m of [hide, lip]) {
      m.material.defines.WK_Q = String(HIDE_TIER[preset]);
      m.material.needsUpdate = true;
    }
    // High and Ultra share their bakes.
    if (BAKE_SIZE[preset] !== BAKE_SIZE[bakedFor]) {
      const old = baked;
      baked = bake(preset);
      for (const k of ['tHideA', 'tHideB', 'tDetail', 'tBodyA', 'tBodyB']) uniforms[k].value = baked[k];
      api.textures = baked;
      old.dispose();
    }
    bakedFor = preset;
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
