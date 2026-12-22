/**
 * Hair shading and motion for the groom (docs/notes/v2-face.md, "Round 3", 4.3 and 4.4), chained
 * on the rider's hair material:
 *  - each card draws 8 to 14 tapered strands in the fragment shader, each with its own fine wave,
 *    length and tint (no root block, ragged tips and edges); the shell (uv in the solid column)
 *    is opaque, dark and faintly streaked;
 *  - coverage sharpened by its derivative (alpha to coverage where the target is multisampled,
 *    the material's alpha test otherwise), no blending and no sorting;
 *  - wrapped diffuse, two tangent lobes (a narrow pale one shifted to the tip, a wide hair-tinted
 *    one shifted to the root), darker inner layers and roots, a back-light glow on outer tips;
 *  - motion in the vertex shader: wind with a per-clump phase and a lag from the head's own
 *    motion (one CPU spring, no allocation), clamped so nothing moves in toward the neck;
 *  - goggles worn: the hair is pressed under the strap.
 */
import * as THREE from 'three';
import { HC } from './headSdf.js';
import { CARD_U, SHELL_U, KIND_KID, KIND_SCALP } from './headHair.js';

const HAIR_VERT = /* glsl */ `
attribute vec3 aTan;
attribute float aStrand;
attribute vec2 aSway;
attribute float aDepth;
attribute vec3 aPress;
attribute float aRootF;
uniform vec3 uHairWind;
uniform vec3 uHairLag;
uniform float uHairT;
uniform float uGoggle;
varying vec3 vHTan;
varying float vHStrand;
varying vec2 vHUv;
varying float vHDepth;
varying float vHRoot;
varying vec3 vHPosR;
varying vec3 vHTanR;
varying float vHAcross;
`;

// Motion (rig rest space, metres) before skinning; the head centre HC is the frame's origin.
// Shared by the colour pass and the hair's shadow depth pass (same displacement in both).
const HAIR_MOTION = /* glsl */ `
	{
		vec3 hp = transformed - vec3( ${HC.x.toFixed(4)}, ${HC.y.toFixed(4)}, ${HC.z.toFixed(4)} );
		float sw = aSway.x;
		// Goggles worn: the groom's own compression under the strap (baked per vertex, mm).
		transformed += aPress * 0.001 * uGoggle;
		// Wind with gusts travelling along the lock (phase by clump and by length), the lag of
		// the head's motion, and a lift of the tips away from the head in the wind.
		float gst = 0.55 + 0.45 * sin( uHairT * 2.3 + aSway.y + 3.0 * sw ) + 0.15 * sin( uHairT * 5.1 + aSway.y * 2.0 );
		vec3 off = ( uHairWind * gst + uHairLag ) * sw;
		vec3 outD = normalize( hp + vec3( 0.0, 0.02, 0.0 ) );
		off += outD * ( length( uHairWind ) * 0.32 + length( uHairLag ) * 0.25 ) * sw * ( 0.6 + 0.4 * sin( uHairT * 1.7 + aSway.y ) );
		// Below the jaw nothing moves in toward the neck (no clipping into neck, scarf, shoulders).
		vec2 rad = normalize( hp.xz + vec2( 1e-5 ) );
		float inw = dot( off.xz, rad );
		off.xz -= rad * min( inw, 0.0 ) * smoothstep( -0.03, -0.065, hp.y );
		// In front of the ears nothing swings in across the face (round 4: a curl over the jaw).
		float hFr = smoothstep( 0.0, -0.045, hp.z );
		off.x -= sign( hp.x ) * min( off.x * sign( hp.x ), 0.0 ) * hFr * 0.85;
		off.z = mix( off.z, max( off.z, 0.0 ), hFr * 0.7 );
		// And never down into the cowl.
		off.y = max( off.y, -0.4 * length( off.xz ) );
		// Face keep-out (round 5): beside and below the face nothing swings forward past the
		// cheek plane (rig z is -f; the same limit as the bake's, hairGroom.js faceKeepF).
		{
			float ymm = hp.y * 1000.0;
			float fm = ( 30.0 + 34.0 * smoothstep( -75.0, 18.0, ymm ) ) * 0.001;
			float kf = step( ymm, 18.0 ) * step( 0.022, abs( hp.x ) );
			off.z = mix( off.z, max( off.z, min( 0.0, -fm - hp.z ) ), kf );
		}
		// Collar and shoulders (round 5): below the jaw a moving end stays outside a capsule round
		// the neck and the scarf (no further in than it rests), and never sinks below its rest.
		{
			vec3 np = hp + off;
			vec2 c0 = hp.xz - vec2( 0.0, 0.011 );
			vec2 c1 = np.xz - vec2( 0.0, 0.011 );
			float rmin = min( length( c0 ), 0.104 );
			float l1 = length( c1 );
			float yb = smoothstep( -0.07, -0.1, np.y );
			off.xz += c1 / max( l1, 1e-4 ) * max( rmin - l1, 0.0 ) * yb;
			off.y = max( off.y, -0.004 * yb );
		}
		transformed += off;
	}
`;

const HAIR_FRAG = /* glsl */ `
varying vec3 vHTan;
varying float vHStrand;
varying vec2 vHUv;
varying float vHDepth;
varying float vHRoot;
varying vec3 vHPosR;
varying vec3 vHTanR;
varying float vHAcross;
float hOccG = 1.0;
float hStrN = 0.5;
float hThru = 1.0;
float hHash( float n ) { return fract( sin( n ) * 43758.5453 ); }
// Coverage of an edge at signed distance d (inside negative), w units to the pixel: a ramp one pixel
// wide, so a fragment is fully in or out but for the edge itself. (A wide soft ramp handed to alpha to
// coverage came out as a coarse stipple on drivers that dither the coverage mask.)
float hEdge1( float d, float w ) { return clamp( 0.5 - d / w, 0.0, 1.0 ); }
// A lock card (round 9): a bundle of strand groups inside an envelope that opens from a point at the scalp
// and gathers to a point at the end. The groups keep their place across the envelope, so they part and
// join with it (never a comb of parallel lines), each with its own start and end; where they thin out
// toward their ends the lock splits. A few loose strands run beside it. lod 0 is close (single hairs), 1 is
// far (one smooth, solid lock). face: 1 seen flat, 0 edge on. tint: value along single hairs.
float hairLock( vec2 uv, float sid, float rootF, float deep, float face, out float tint ) {
	// (Round 8: the id is one number per card, but it arrives interpolated; its last bits differ from
	// pixel to pixel on some GPUs, and every hash of it with them: the grain in the locks on NVIDIA.)
	float id = floor( abs( sid ) * 16.0 + 0.5 ) / 16.0;
	float kid = step( ${KIND_KID.toFixed(1)}, id );
	float baby = step( sid, 0.0 );
	float h0 = hHash( id * 7.31 );
	float fw = fwidth( uv.x ) + 1e-4;
	float fv = fwidth( uv.y ) + 1e-4;
	float v = uv.y;
	float lod = smoothstep( 0.05, 0.16, fw );
	float x0 = uv.x - 0.5 + ( 0.03 * sin( v * 11.0 + h0 * 6.28 ) + 0.012 * sin( v * 27.0 + h0 * 17.0 ) ) * ( 1.0 - lod );
	// The envelope: a point at the scalp (the first two centimetres), full along the lock, gathered at the end.
	float open = mix( 0.12, 1.0, smoothstep( 0.0, clamp( rootF * 2.6, 0.04, 0.3 ), v ) );
	float gath = pow( clamp( ( 1.0 - v ) / 0.4, 0.0, 1.0 ), 0.6 );
	float cw = mix( 0.4, 0.46, lod ) * open * mix( 0.16 * ( 1.0 - lod ), 1.0, gath );
	cw *= mix( 0.3, 1.0, smoothstep( 0.06, 0.3, face ) );
	float q = x0 / max( cw, 1e-3 );
	float qw = fw / max( cw, 0.02 );
	// Strand groups: about seven across the lock, each with its own reach.
	// (Uneven widths, wandering along it: even ones looked like corduroy.)
	float gs = ( q * 0.5 + 0.5 ) * mix( 7.0, 5.0, kid ) + 0.75 * sin( q * 3.1 + h0 * 9.0 + v * 2.0 ) + 0.5 * sin( v * 4.0 + h0 * 6.28 );
	float gi = floor( gs );
	float gf = fract( gs ) - 0.5;
	float gh = hHash( gi * 1.93 + id * 1.31 );
	float gh2 = hHash( gi * 5.17 + id * 2.77 );
	float gEnd = mix( 1.0 - 0.3 * gh * gh, 0.985, lod );
	float gSt = max( rootF, 0.015 ) * mix( 1.5 * gh2, 0.3, lod );
	// Solid side by side along the lock, thinning to a hair over the last quarter of their own length.
	float gT = ( gEnd - v ) / mix( 0.16, 0.34, gh2 );
	float gHalf = mix( 0.56, 0.06, pow( 1.0 - clamp( gT, 0.0, 1.0 ), 1.4 ) );
	float edgeR = 1.0 - 0.26 * gh * ( 1.0 - lod );
	float a = hEdge1( ( abs( q ) - edgeR ) , qw );
	a *= mix( hEdge1( abs( gf ) - gHalf, max( fwidth( gs ), 1e-3 ) ), 1.0, max( lod, step( 0.55, gHalf ) ) );
	a *= hEdge1( v - gEnd, fv ) * hEdge1( gSt - v, fv ) * ( 1.0 - baby );
	// Loose strands beside it, gathering with it into the end. Baby hairs are strands only.
	if ( lod < 0.7 && a < 0.999 && abs( x0 ) < cw * 1.35 + 0.05 ) for ( int i = 0; i < HAIR_N; i ++ ) {
		float fi = float( i );
		float h1 = hHash( id * 17.13 + fi * 3.71 );
		float h2 = fract( h1 * 13.37 + 0.31 );
		float h3 = fract( h1 * 71.93 + 0.57 );
		float len = mix( 0.8, 0.99, h2 );
		float v0 = mix( 0.1 + 0.3 * h3, 0.45 * fract( h1 * 5.17 + 0.2 ), baby );
		float vv = ( v - v0 ) / max( len - v0, 0.05 );
		if ( vv > 1.0 || vv < 0.0 ) continue;
		float sg = h1 < 0.5 ? -1.0 : 1.0;
		float cx = mix( sg * cw * ( 0.9 + 0.32 * h3 * sin( vv * 3.14 ) ), ( h1 - 0.5 ) * 0.9 * ( 1.0 - 0.5 * vv ), baby );
		cx += 0.02 * sin( vv * ( 5.0 + 5.0 * h3 ) + h1 * 6.28 ) * smoothstep( 0.05, 0.4, vv );
		float w = HAIR_W * ( 1.0 - 0.5 * baby ) * ( 1.0 - 0.7 * vv * vv ) * ( 0.5 + 0.5 * h2 );
		// A strand much thinner than a pixel drops out whole (its own distance each), it never half fades.
		if ( w < fw * ( 0.3 + 0.5 * h3 ) ) continue;
		a = max( a, hEdge1( abs( ( baby > 0.5 ? uv.x - 0.5 : x0 ) - cx ) - 0.5 * max( w, fw ), fw ) );
	}
	// Single hairs along the lock (they too keep their place in the envelope) at two scales.
	float hq = q * 0.5 + 0.5;
	float sx2 = hq * 46.0 + 1.6 * sin( v * 7.0 + h0 * 3.0 ) + gh * 2.0;
	float sh2 = hHash( floor( sx2 ) + id * 1.7 );
	float sx3 = hq * 110.0 + 2.0 * sin( v * 9.0 + h0 * 5.0 );
	float sh3 = hHash( floor( sx3 ) + id * 2.9 );
	float fade1 = 1.0 - smoothstep( 0.3, 0.8, 7.0 * qw * 0.5 );
	float fade2 = 1.0 - smoothstep( 0.25, 0.7, 46.0 * qw * 0.5 );
	float fade3 = 1.0 - smoothstep( 0.25, 0.7, 110.0 * qw * 0.5 );
	float groove = smoothstep( 0.28, 0.5, abs( gf ) );
	tint = mix( 0.95, ( 0.86 + 0.24 * gh ) * ( 1.0 - 0.2 * groove * gh2 ), fade1 );
	tint *= 1.0 + 0.4 * ( sh2 - 0.5 ) * fade2 + 0.42 * ( sh3 - 0.5 ) * fade3;
	// Dark lines between hairs (colour, not holes).
	tint *= 1.0 - 0.4 * smoothstep( 0.82, 0.95, sh2 ) * fade2 * ( 1.0 - baby );
	// The lock's edges turn away into the shade of its neighbours.
	{
		float ed = min( abs( q ), 1.0 );
		tint *= 1.0 - 0.42 * ed * ed * ( 1.0 - baby );
	}
	hStrN = mix( 0.5, mix( gh, fract( gh + sh2 + 0.4 * sh3 ), 0.6 * fade2 ), fade1 );
	return a;
}
`;

/**
 * Redraw the rider's hair alpha texture: loose tapered strands over u 0..CARD_U (no solid root
 * block, so the cards' shadows are strands too) and a solid column past it for the shell.
 */
export function redrawHairAlpha(tex) {
  const c = tex?.image;
  const g = c?.getContext?.('2d');
  if (!g) return;
  const W = c.width;
  const H = c.height;
  g.clearRect(0, 0, W, H);
  let s = 777;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  g.lineCap = 'round';
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  const CW = W * CARD_U;
  // The lock body (pointed core, as the colour pass draws it), so the shadow is the lock's.
  g.beginPath();
  for (let i = 0; i <= 40; i++) {
    const v = i / 40;
    g.lineTo(CW * (0.5 - 0.39 * (1 - 0.85 * v ** 1.7)), v * H);
  }
  for (let i = 40; i >= 0; i--) {
    const v = i / 40;
    g.lineTo(CW * (0.5 + 0.39 * (1 - 0.85 * v ** 1.7)), v * H);
  }
  g.fill();
  for (let k = 0; k < 60; k++) {
    const x0 = CW * (0.5 + (rnd() - 0.5) * 0.9);
    const len = H * (0.7 + 0.3 * rnd());
    const sway = (rnd() - 0.5) * CW * 0.1;
    const w = CW * 0.02 * (0.7 + 0.6 * rnd());
    for (let i = 0; i < 10; i++) {
      const t0 = i / 10;
      const t1 = (i + 1) / 10;
      g.globalAlpha = 0.9 * (1 - 0.6 * t1 * t1);
      g.lineWidth = w * (1 - 0.6 * t1);
      g.beginPath();
      g.moveTo(x0 + sway * t0 * t0, t0 * len);
      g.lineTo(x0 + sway * t1 * t1, t1 * len);
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  g.fillStyle = '#fff';
  const x1 = Math.floor(W * (CARD_U + 0.015));
  g.fillRect(x1, 0, W - x1, H);
  tex.needsUpdate = true;
}

/**
 * Patch the rider's hair material. Returns the motion uniforms (head.js drives them through
 * createHairMotion).
 * @param {THREE.Material} mat the rider's hair material (alpha to coverage, alpha test)
 * @param {{ high: boolean, low: boolean }} o
 */
export function patchHairMaterial(mat, o) {
  // (o is read again at every compile and for the program key: head.js passes getters on the live tier.)
  if (mat.userData.v2hair) return mat.userData.v2hair;
  const U = {
    uHairWind: { value: new THREE.Vector3() },
    uHairLag: { value: new THREE.Vector3() },
    uHairT: { value: 0 },
    uGoggle: { value: 0 },
  };
  mat.userData.v2hair = U;
  if ('sheen' in mat) mat.sheen = 0;
  mat.roughness = 0.62;
  mat.envMapIntensity = 0.18;
  const prev = mat.onBeforeCompile;
  const shellU = ((CARD_U + SHELL_U) / 2).toFixed(3);
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${HAIR_VERT}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${HAIR_MOTION}`)
      .replace(
        '#include <defaultnormal_vertex>',
        `#include <defaultnormal_vertex>
	{
		vec3 ht = aTan;
		#ifdef USE_SKINNING
			ht = ( skinMatrix * vec4( aTan, 0.0 ) ).xyz;
		#endif
		vHTan = normalMatrix * ht;
		vHStrand = aStrand;
		vHUv = uv;
		vHDepth = aDepth;
		vHRoot = aRootF;
		vHPosR = position - vec3( ${HC.x.toFixed(4)}, ${HC.y.toFixed(4)}, ${HC.z.toFixed(4)} );
		vHTanR = aTan;
		vHAcross = aSway.y;
	}`,
      );
    // Cards are two-sided but shade by the hair volume's normal from either side (a flipped
    // normal lit the shaded side of the head: the ash-blond back).
    let fs = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n\tnormal = normalize( vNormal );\n\t// Round 5: each strand group turns a little about the hair (no flat ribbon of light).\n\tnormal = normalize( normal + ( hStrN - 0.5 ) * 0.55 * normalize( cross( vHTan, normal ) + 1e-6 ) );\n\tnonPerturbedNormal = normal;');
    fs = fs.replace('#include <common>', `#include <common>\n#define HAIR_N ${o.low ? 2 : o.high ? 5 : 2}\n#define HAIR_W ${o.low ? '0.1' : '0.07'}\n${HAIR_FRAG}`);
    fs = fs.replace(
      '#include <alphamap_fragment>',
      `#include <alphamap_fragment>
	float hShell = step( ${shellU}, vHUv.x );
	if ( hShell > 0.5 && vHStrand > ${(KIND_SCALP + 0.5).toFixed(1)} ) {
		// Shell: opaque, dark, streaked faintly along the hair; the deepest layer.
		diffuseColor.a = 1.0;
		// Streaks down the hair (column = vHStrand, down = vHUv.y) with dark gaps.
		float sx = vHStrand * 5.0 + 1.2 * sin( vHUv.y * 14.0 + vHStrand );
		float gap = smoothstep( 0.3, 0.5, abs( fract( sx ) - 0.5 ) );
		diffuseColor.rgb *= ( 0.8 + 0.3 * hHash( floor( sx ) ) ) * ( 1.0 - 0.25 * gap );
		// (Round 8: matt, too: a sheen on it drew a fan of stripes in the part.)
		// (Round 9: lit nearly as the locks are, so where they part it reads as hair farther in.)
		hOccG = mix( 0.52, 0.92, vHDepth );
		hThru = 0.0; // (Round 7: no light comes through the solid inner mass.)
	} else if ( hShell > 0.5 ) {
		// Scalp layer (round 5): fine hairs lying along the groom's flow, slanted against the
		// meridian (across - slope * along: up and back away from the part), each a tapered dash of
		// its own length, wandering in its column. vHDepth is the height over the root line (mm);
		// each hair adds its own offset and groups of hairs a slower one, so the line is ragged
		// hair by hair, with fine single hairs ahead of a thickening band (no ruled edge, no cap).
		float al = vHUv.y * 100.0;
		// (Round 9: slanted from the hairline up, not from the frame's far origin, where a small change of
		// slant from vertex to vertex laid the hairs sideways; every other column leans its own way.)
		float acS = ( vHAcross + vHRoot * vHDepth ) / 0.42;
		{
			float lean = hHash( floor( acS / 3.0 ) * 0.37 ) - 0.5;
			acS += lean * 0.9 * vHDepth * step( vHDepth, 14.0 );
		}
		float ci = floor( acS );
		float hs = hHash( ci * 1.37 + 11.0 );
		float hs2 = hHash( ci * 2.71 + 5.0 );
		float gq = acS / 26.0;
		float g0 = floor( gq );
		float gf = fract( gq );
		float gn = mix( hHash( g0 * 3.1 + 0.7 ), hHash( g0 * 3.1 + 3.8 ), gf * gf * ( 3.0 - 2.0 * gf ) );
		float dl = vHDepth + ( hs - 0.5 ) * 5.0 + ( gn - 0.5 ) * 7.0;
		float cov = smoothstep( -1.5, 12.0, dl );
		float dashL = mix( 6.0, 17.0, hs2 );
		float sgp = ( al + hs * 37.0 ) / dashL;
		float sg = floor( sgp );
		float sf = fract( sgp );
		float thr = hHash( ci * 0.71 + sg * 3.3 );
		float cxs = 0.5 + 0.12 * sin( al * ( 0.2 + 0.25 * hs2 ) + hs * 6.28 );
		float lineW = ( 1.0 - smoothstep( 0.1, 0.34, abs( fract( acS ) - cxs ) / ( 1.0 - 0.55 * sf ) ) ) * smoothstep( 0.0, 0.12, sf ) * ( 1.0 - smoothstep( 0.6, 1.0, sf ) );
		float sub = smoothstep( 0.35, 1.2, fwidth( acS ) );
		float strandA = smoothstep( thr - 0.06, thr + 0.06, cov * 1.25 ) * mix( lineW, 0.6, sub ) * mix( 0.7, 1.0, cov );
		// (Merge: nothing where nothing grows; a hair with a low threshold drew a fleck on the bare
		// forehead.)
		strandA *= smoothstep( 0.02, 0.12, cov );
		float avgA = smoothstep( 0.05, 0.75, cov );
		diffuseColor.a = max( mix( strandA, avgA, sub ), smoothstep( 0.72, 1.0, cov ) );
		// The fine hairs at the edge are lighter (single hairs over skin, not a dark mass).
		diffuseColor.rgb *= ( 0.92 + 0.16 * thr ) * mix( 1.3, 1.0, smoothstep( 0.3, 0.9, cov ) );
		// (Round 7: the scalp shows only down in the part: no sheen there.)
		hOccG = 0.6;
		hThru = 0.0;
		hStrN = 0.35 + 0.3 * thr;
	} else {
		float hTint;
		vec3 hFn = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) + 1e-7 );
		float hA = hairLock( vec2( vHUv.x / ${CARD_U.toFixed(3)}, vHUv.y ), vHStrand, vHRoot, vHDepth, abs( dot( hFn, normalize( vViewPosition ) ) ), hTint );
		diffuseColor.a = hA;
		// Darker roots and inner layers (self-shadow), the outer ends open to the light.
		hOccG = mix( 0.52, 1.0, vHDepth ) * mix( 0.85, 1.0, smoothstep( 0.0, 0.3, vHUv.y ) );
		diffuseColor.rgb *= hTint * mix( hOccG, 1.0, 0.3 * smoothstep( 0.5, 1.0, vHUv.y ) );
	}`,
    );
    // Coverage (round 4): alpha to coverage takes the soft alpha as it is (High: multisampled);
    // without multisampling the alpha is dithered per pixel instead of cut at one threshold.
    fs = fs.replace(
      '#include <alphatest_fragment>',
      // Multisampled (High): the pixel-wide edge ramp becomes coverage. Otherwise one cut at the middle
      // of it (FXAA smooths the edge; a dither here speckled the outline).
      o.high ? 'if ( diffuseColor.a < 0.12 ) discard;' : 'if ( diffuseColor.a < 0.5 ) discard;\n\tdiffuseColor.a = 1.0;',
    );
    // Hair lighting: wrapped diffuse, two shifted tangent lobes, back-light through the tips.
    const lights = sh.fragmentShader.includes('#include <lights_physical_pars_fragment>');
    if (lights) {
      let chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
      chunk = chunk.replace(
        'vec3 irradiance = dotNL * directLight.color;',
        `vec3 irradiance = saturate( ( dot( geometryNormal, directLight.direction ) + 0.25 ) / 1.25 ) * directLight.color * mix( 0.55, 0.85, hOccG );`,
      );
      chunk = chunk.replace(
        'vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
        `vec3 specularBRDF;
	{
		vec3 T = normalize( vHTan + 1e-6 );
		vec3 Hh = normalize( directLight.direction + geometryViewDir );
		// Shift per strand group (the band breaks up along the lock instead of a satin stripe).
		float shN = 0.06 * sin( vHStrand * 12.9 ) + 0.22 * ( hStrN - 0.5 );
		vec3 T1 = normalize( T + ( 0.10 + shN ) * geometryNormal );
		vec3 T2 = normalize( T - ( 0.22 + shN ) * geometryNormal );
		float d1 = dot( T1, Hh );
		float d2 = dot( T2, Hh );
		float s1 = pow( max( 0.0, 1.0 - d1 * d1 ), 70.0 );
		float s2 = pow( max( 0.0, 1.0 - d2 * d2 ), 6.0 );
		// Matte with soft highlights: a band of light, never a chrome streak.
		// A soft highlight band shifted along the strand, dimmed in the inner layers.
		specularBRDF = ( vec3( 0.026, 0.0185, 0.012 ) * s1 + 0.09 * s2 * material.diffuseColor ) * hOccG;
		// Back-light (round 4): light through the hair toward the viewer, a soft rim along the
		// silhouette and a faint glow through the thinner ends, in the hair's own colour, on
		// the front of the head as on the back.
		float hBack = pow( saturate( dot( geometryViewDir, - directLight.direction ) ), 3.0 );
		float hRim = 1.0 - abs( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.directDiffuse += directLight.color * material.diffuseColor * hBack * ( 0.12 + 0.6 * pow( hRim, 2.0 ) ) * mix( 0.6, 1.0, smoothstep( 0.3, 1.0, vHUv.y ) ) * hOccG * hThru;
	}`,
      );
      fs = fs.replace('#include <lights_physical_pars_fragment>', chunk);
    }
    // Indirect light in the hair's own hue (never the sky's blue or the sand's orange: no ash or
    // ginger hair in the shade), capped so the unlit side stays dark brown; little sky reflection.
    fs = fs.replace(
      'vec3 totalDiffuse =',
      `{
		const vec3 hLum = vec3( 0.2126, 0.7152, 0.0722 );
		float hIn = dot( reflectedLight.indirectDiffuse, hLum ) / ( dot( diffuseColor.rgb, hLum ) + 1e-4 );
		reflectedLight.indirectDiffuse = diffuseColor.rgb * min( hIn * 1.6, 2.0 ) * hOccG;
		reflectedLight.indirectSpecular *= 0.12 * hOccG;
	}
	vec3 totalDiffuse =`,
    );
    sh.fragmentShader = fs;
  };
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}-v9hair-${o.low ? 'l' : o.high ? 'h' : 'm'}`;
  mat.needsUpdate = true;
  return U;
}

/**
 * The hair's shadow depth material (the rider's alpha-tested depth pass): the same motion and
 * goggle compression as the colour pass, so the shadow moves with the hair.
 * @param {THREE.Material} mat
 * @param {ReturnType<typeof patchHairMaterial>} U
 */
export function patchHairDepth(mat, U) {
  if (!mat || mat.userData.v2hairDepth) return;
  mat.userData.v2hairDepth = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aSway;
attribute vec3 aPress;
uniform vec3 uHairWind;
uniform vec3 uHairLag;
uniform float uHairT;
uniform float uGoggle;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${HAIR_MOTION}`);
  };
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}-v3hairdepth`;
  mat.needsUpdate = true;
}

/**
 * The hair geometry for a level from the bake's arrays (rig space, skinned to the head bone).
 * @param {object} h buildHair() output
 * @param {{ toRig: Function, normalsToRig: Function, flipIndex: Function, headBone: number }} k
 */
export function makeHairGeometry(h, k) {
  const g = new THREE.BufferGeometry();
  const pos = k.toRig(h.position);
  const n = pos.length / 3;
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(k.normalsToRig(h.normal), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(h.uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(h.color, 3));
  g.setAttribute('aAO', new THREE.BufferAttribute(h.ao, 1));
  g.setAttribute('aDirt', new THREE.BufferAttribute(new Float32Array(n), 1));
  g.setAttribute('aTan', new THREE.BufferAttribute(k.normalsToRig(h.tangent), 3));
  g.setAttribute('aStrand', new THREE.BufferAttribute(h.strand, 1));
  g.setAttribute('aSway', new THREE.BufferAttribute(h.sway ?? new Float32Array(n * 2), 2));
  g.setAttribute('aDepth', new THREE.BufferAttribute(h.depth ?? new Float32Array(n).fill(1), 1));
  g.setAttribute('aPress', new THREE.BufferAttribute(h.press ? k.normalsToRig(h.press) : new Float32Array(n * 3), 3));
  g.setAttribute('aRootF', new THREE.BufferAttribute(h.rootFade ?? new Float32Array(n).fill(0.08), 1));
  const si = new Uint16Array(n * 4);
  const sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    si[i * 4] = k.headBone;
    sw[i * 4] = 1;
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setIndex(new THREE.BufferAttribute(k.flipIndex(h.index), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y - 0.02, HC.z), 0.28);
  return g;
}

/**
 * Hair motion (spec 4.4): wind in head space with gusts, and a lag spring driven by the head's
 * world velocity. Writes the uniforms in place; allocates nothing per frame.
 * @param {ReturnType<typeof patchHairMaterial>} U
 * @param {THREE.Bone} headBone
 * @param {THREE.Matrix4} boneInverse the head bone's inverse bind matrix
 */
export function createHairMotion(U, headBone, boneInverse) {
  const M = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const qi = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const prev = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  const x = new THREE.Vector3();
  const v = new THREE.Vector3();
  const wind = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const sc = new THREE.Vector3();
  let first = true;
  let t = 0;
  let gust = 0;
  let dbg = null;
  return {
    /**
     * Debug: { wind: [x, z] (m/s-like, 0..1 each), lag: [x, y, z] (m, world) } or null. Setting it
     * (round 5) also resets the lag spring and the uniforms, so a view after a wind or lag view
     * starts from still hair.
     */
    get debug() {
      return dbg;
    },
    set debug(o) {
      dbg = o ?? null;
      x.set(0, 0, 0);
      v.set(0, 0, 0);
      U.uHairLag.value.set(0, 0, 0);
      U.uHairWind.value.set(0, 0, 0);
    },
    /**
     * @param {number} dt
     * @param {{ world?: any, state?: any }} ctx
     * @param {number} goggle 0..1 goggles worn
     */
    update(dt, ctx, goggle = 0) {
      if (!headBone || !(dt > 0)) return;
      dt = Math.min(dt, 0.05);
      t += dt;
      M.multiplyMatrices(headBone.matrixWorld, boneInverse);
      M.decompose(pos, q, sc);
      qi.copy(q).invert();
      if (first) {
        prev.copy(pos);
        first = false;
      }
      vel.subVectors(pos, prev).divideScalar(dt);
      prev.copy(pos);
      if (vel.lengthSq() > 400) vel.setScalar(0); // a teleport, not motion
      const mode = ctx.state?.mode;
      const riding = mode === 'riding' || mode === 'ride';
      const storm = ctx.world?.storm ?? 0;
      const lim = riding || storm > 0.3 || this.debug ? 0.07 : 0.04;
      // Lag: the hair trails the head's motion (a damped spring toward -velocity).
      tgt.copy(vel).multiplyScalar(-0.016);
      if (this.debug?.lag) tgt.fromArray(this.debug.lag);
      tgt.y *= 0.5;
      tgt.clampLength(0, lim);
      const K = 60;
      const C = 9;
      v.addScaledVector(tmp.subVectors(tgt, x).multiplyScalar(K).addScaledVector(v, -C), dt);
      x.addScaledVector(v, dt);
      x.clampLength(0, lim);
      U.uHairLag.value.copy(x).applyQuaternion(qi);
      // Wind: the world's (xz, 0..1) with slow gusts.
      const w = this.debug?.wind ? { dir: { x: this.debug.wind[0], y: this.debug.wind[1] }, strength: 1 } : ctx.world?.wind;
      gust += dt * 0.7;
      const ws = w ? (w.strength ?? 0) : 0;
      const g = 0.75 + 0.25 * Math.sin(gust) * Math.sin(gust * 0.37 + 1.3);
      wind.set(w?.dir?.x ?? 0, 0, w?.dir?.y ?? 0).multiplyScalar(Math.min(lim, (0.01 + 0.034 * ws + 0.03 * storm) * g));
      U.uHairWind.value.copy(wind).applyQuaternion(qi);
      U.uHairT.value = t;
      U.uGoggle.value = goggle;
    },
  };
}
