/**
 * Rock ground look (docs/specs/scenery-realism.md P2): GLSL used by rockMaterial.js under
 * the pavement define, and the ragged tuck of the pavement edge used by scatter.js.
 *
 * Joints are drawn as real cracks (1.5-6 cm wide) instead of a dark 0.3-0.6 m occlusion
 * band: dark inside, the wall that faces the camera tilted toward its own normal so the sun
 * lights one wall and not the other, the floor visible only when looking down into it, a
 * chipped pale lip, and sand lying a little below the lip in about 60% of the open joints.
 * All ALU (no new fetch): the joint coordinate is evaluated once with its gradient.
 * @module world/rockLook/pavementLook
 */

/**
 * GLSL `rkJointG(p, out g)`: `rkJoint` (rockMaterial.js) plus the unit xz direction away
 * from the nearest joint. A function of the joint spacings so this module does not import
 * rockMaterial.js (which imports it).
 * @param {number} JOINT_A
 * @param {number} JOINT_B
 * @returns {string}
 */
export const paveJointFn = (JOINT_A, JOINT_B) => /* glsl */ `
vec4 rkJointG( vec2 p, out vec2 g ) {
	float ang = 0.62 + 0.35 * sin( p.x * 0.0011 + 0.4 ) * sin( p.y * 0.0013 - 1.1 );
	float ca = cos( ang );
	float sa = sin( ang );
	vec2 w = p + vec2(
		2.2 * sin( p.y * 0.041 + 1.7 ) + 0.8 * sin( p.y * 0.19 + p.x * 0.07 ) + 0.3 * sin( p.y * 0.61 - p.x * 0.23 ),
		2.2 * sin( p.x * 0.037 - 0.6 ) + 0.8 * sin( p.x * 0.17 - p.y * 0.09 ) + 0.3 * sin( p.x * 0.67 + p.y * 0.29 ) );
	float u0 = ( w.x * ca + w.y * sa ) / ${JOINT_A.toFixed(3)};
	float ua = u0 + 0.2 * sin( u0 * 1.9 + 0.7 ) + 0.08 * sin( u0 * 4.3 + 2.9 );
	float dd = 1.0 + 0.38 * cos( u0 * 1.9 + 0.7 ) + 0.344 * cos( u0 * 4.3 + 2.9 );
	float ka = floor( ua );
	float fa = ua - ka;
	float sb = ${JOINT_B.toFixed(3)} * ( 0.6 + 1.2 * fract( ka * 0.7548 ) );
	float ab = ang + ( fract( ka * 0.3819 ) - 0.5 ) * 0.6;
	float ub = ( w.y * cos( ab ) - w.x * sin( ab ) ) / sb + fract( ka * 0.618034 );
	float kb = floor( ub );
	float fb = ub - kb;
	float na = fa < 0.5 ? ka : ka + 1.0;
	float da = min( fa, 1.0 - fa ) * ${JOINT_A.toFixed(3)} / dd;
	float nb = fb < 0.5 ? kb : kb + 1.0;
	float onB = fract( nb * 0.4142 + ka * 0.732 ) < 0.62 ? 1.0 : 0.0;
	float db = mix( sb, min( fb, 1.0 - fb ) * sb, onB );
	float kbe = fract( kb * 0.4142 + ka * 0.732 ) < 0.62 ? kb : kb - 1.0;
	float master = ( da < db && fract( na * 0.1373 ) < 0.3 ) ? 1.0 : 0.0;
	float id = fract( sin( mod( ka * 7.31 + kbe * 3.17, 1000.0 ) * 12.9898 ) * 43758.5453 );
	float op = da < db ? fract( na * 0.531 ) : fract( nb * 0.29 + ka * 0.11 );
	vec2 gA = vec2( ca, sa ) * ( fa < 0.5 ? 1.0 : -1.0 );
	vec2 gB = vec2( -sin( ab ), cos( ab ) ) * ( fb < 0.5 ? 1.0 : -1.0 );
	g = da < db ? gA : gB;
	return vec4( min( da, db ), master, id, master > 0.5 ? 1.0 : op * op );
}
`;

/** Replaces the old joint block (defines rkJ, rkCrack, rkShoulder = 0 and the crack terms). */
export const PAVE_JOINT = /* glsl */ `
vec2 rkJg;
vec4 rkJ = rkJointG( rkP.xz, rkJg );
// The joint net is projected from above: it fades out on steep faces.
float rkFlat = smoothstep( 0.72, 0.88, rkN0.y );
// Half width 0.6-4.5 cm by openness, master joints wider; it changes along the crack with
// the half-metre noise, and the edge is ragged at the scale of the grain.
float rkJw = clamp( ( 0.0075 + 0.008 * rkN2.g ) * ( 0.45 + 1.3 * rkJ.w ) * ( 1.0 + 0.8 * rkJ.y ) * ( 0.45 + 1.2 * rkN3.r ), 0.006, 0.045 );
float rkAA = max( rkFp, 0.0015 );
float rkJd = rkJ.x + ( rkY1.b - 0.5 ) * 0.014 * rkF1;
float rkIn = 1.0 - smoothstep( rkJw - 0.5 * rkAA, rkJw + 0.5 * rkAA, rkJd );
// Under a pixel the crack keeps its coverage, not its contrast.
float rkCrack = rkIn * min( 1.0, 2.0 * rkJw / rkAA ) * rkFlat;
// Lip, fill and lit wall exist only where the crack is resolved (1.5 px and more): a
// thinner crack is one continuous dark line, never dashes.
float rkRes = smoothstep( 0.5, 1.5, 2.0 * rkJw / rkAA );
float rkShoulder = 0.0;
// Looking into the crack: the floor shows only when looking down into it; the half whose
// wall faces the camera shows that wall.
vec3 rkVv = normalize( cameraPosition - rkP );
float rkTanV = sqrt( max( 1.0 - rkVv.y * rkVv.y, 0.0 ) ) / max( rkVv.y, 0.05 );
float rkDepth = 0.08 + 0.17 * rkJ.w;
float rkFloorVis = clamp( 2.0 * rkJw / ( rkDepth * rkTanV + 1e-3 ), 0.0, 1.0 );
float rkFarWall = smoothstep( 0.2, -0.2, dot( rkJg, normalize( rkVv.xz + 1e-5 ) ) );
// Chipped lip: 3-5 cm beyond the edge, broken by the detail relief.
float rkLipW = 0.03 + 0.02 * rkN1.b;
float rkLip = ( 1.0 - smoothstep( rkJw, rkJw + rkLipW, rkJd ) ) * ( 1.0 - rkIn ) * rkFlat
	* smoothstep( 0.4, 0.58, rkH1 + 0.25 * ( rkN2.b - 0.5 ) ) * min( 1.0, rkLipW / rkAA ) * rkRes;
// Sand in about 60% of the open joints.
// ... in pockets 0.3-1.5 m long along the crack, not as a continuous line.
float rkAlong = dot( rkP.xz, vec2( -rkJg.y, rkJg.x ) ) / 0.9 + 3.1 * rkJ.z;
float rkSeg = fract( sin( floor( rkAlong ) * 91.7 + rkJ.z * 47.3 ) * 4375.85 );
float rkSegF = min( fract( rkAlong ), 1.0 - fract( rkAlong ) );
// The sand does not reach the walls everywhere: its width changes with the fine noise.
float rkFillW = rkJw * ( 0.15 + 1.0 * smoothstep( 0.32, 0.68, rkN3.b ) );
float rkFill = step( 0.2, rkJ.w ) * step( 0.58, rkSeg ) * smoothstep( 0.0, 0.3, rkSegF ) * smoothstep( 0.3, 0.42, rkN2.g + 0.15 * rkN1.r )
	* ( 1.0 - smoothstep( rkFillW * 0.7, rkFillW, rkJd ) ) * rkCrack * rkRes;
`;

/** After the occlusion terms: crack interior, lip, filled cracks, risers. */
export const PAVE_POST = /* glsl */ `
float rkOpen = rkCrack * ( 1.0 - rkFill );
// The far wall catches light only near its top (the near wall shades the rest).
float rkWallTop = rkFarWall * smoothstep( 0.45, 0.95, rkJd / rkJw ) * rkRes;
float rkInt = mix( 0.1, 0.34, rkWallTop * ( 1.0 - rkFloorVis ) ) + 0.16 * rkFloorVis;
rkAlb = mix( rkAlb, rkAlb * rkInt, rkOpen );
rkAO *= 1.0 - 0.6 * rkOpen * ( 1.0 - 0.5 * rkFloorVis );
// Sand below the lip: a shade line along both edges of a filled crack.
rkAlb *= 1.0 - rkFill * ( 0.42 + 0.3 * smoothstep( 0.4, 1.0, rkJd / rkFillW ) );
rkAlb = mix( rkAlb, rkAlb * 1.06, rkLip * ( 1.0 - rkSandAmt ) );
// Slab steps: risers darker than treads.
rkAlb *= mix( 0.6, 1.0, smoothstep( 0.35, 0.6, rkN0.y ) ) * mix( 0.82, 1.0, smoothstep( 0.8, 0.95, rkNs.y ) );
rkRough = mix( rkRough, mix( 0.78, 0.95, clamp( rkCav, 0.0, 1.0 ) ), 1.0 - rkSandAmt );
`;

/** After the final normal: crack walls and lips turn toward the crack. */
export const PAVE_NORMAL = /* glsl */ `
vec3 rkWallN = normalize( vec3( -rkJg.x, 0.35, -rkJg.y ) );
vec3 rkLipN = normalize( vec3( -rkJg.x * 0.7, 1.0, -rkJg.y * 0.7 ) );
rkNW = normalize( mix( rkNW, rkWallN, rkOpen * rkWallTop * 0.85 ) );
rkNW = normalize( mix( rkNW, rkLipN, rkLip * 0.85 ) );
`;

/**
 * Vertex: rock ground sinks under the terrain toward the edge of the far tile ring (the
 * terrain's rock takes over). Measured from the ring's centre (`uRkPaveC`: x, z, half size),
 * not from the camera, so the sheet is always under the ground before its tiles end: with a
 * two-tile far ring that is about 150 to 230 m from the camera, with one tile 60 to 135 m.
 */
export const PAVE_SINK = /* glsl */ `
float rkRingD = max( abs( rkW.x - uRkPaveC.x ), abs( rkW.z - uRkPaveC.y ) );
rkW.y -= 0.8 * smoothstep( uRkPaveC.z - min( 67.0, 0.28 * uRkPaveC.z ), uRkPaveC.z - 8.0, rkRingD );
`;

/**
 * Tell the pavement materials where the far tile ring is (scatter.js, when the ring moves).
 * @param {import('three').Material[]} materials from createRockMaterial({ pavement: true })
 * @param {number} cx ring centre x
 * @param {number} cz ring centre z
 * @param {number} half half size of the ring, metres
 */
export function setPaveRing(materials, cx, cz, half) {
  for (const m of materials) m.userData.rockUniforms?.uRkPaveC?.value.set(cx, cz, half);
}

/**
 * Fragment, after the albedo: toward the hand-over distance the rock ground takes the terrain
 * shader's pavement palette (#9A5E40 .. #C9A983 by the broad noise), so one exposure does not
 * switch look inside the play distance.
 */
export const PAVE_FAR = /* glsl */ `
float rkFarK = smoothstep( 110.0, 215.0, rkDist );
vec3 rkFarC = mix( vec3( 0.323, 0.112, 0.051 ), vec3( 0.584, 0.397, 0.227 ), smoothstep( 0.3, 0.7, rkN1.r ) ) * ( 0.9 + 0.2 * rkN2.g );
rkAlb = mix( rkAlb, mix( rkFarC, rkSandC, rkSandAmt ), rkFarK * 0.7 );
`;

/**
 * Ragged extra tuck (metres, 0..0.06) of the pavement surface along its sand border, so the
 * line where it meets the ground is broken at the scale of a hand. Pure.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function paveTuckNoise(x, z) {
  const n = Math.sin(x * 3.1 + z * 1.7) * Math.sin(z * 2.3 - x * 0.9) + 0.5 * Math.sin(x * 7.9 - z * 5.3);
  return 0.03 + 0.02 * n;
}
